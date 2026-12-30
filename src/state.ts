// 插件实例级状态：并发闸门、在途请求的 AbortController 表。
// 全部由 ctx.effect() 管理生命周期，HMR 重载时安全销毁重建。

// Gate 接口定义在 core/config.ts（core 层需要它但不能反向依赖这里），此处 re-export。
import type { Gate } from './core/config.js';

export type { Gate };

export interface State {
  gate: Gate;
  /**
   * 在途请求的取消句柄，按作业/调用标识索引。
   *
   * 存在的意义是 HMR：热重载会销毁旧插件实例，没有这张表的话
   * 旧实例派出的上游请求会一直跑到超时（最长 10 分钟）。
   */
  abortControllers: Map<string, AbortController>;
  dispose(): void;
}

export interface CreateStateOptions {
  maxConcurrency: number;
}

export function createState({ maxConcurrency }: CreateStateOptions): State {
  const limit = Number.isFinite(maxConcurrency) ? Math.max(1, Math.floor(maxConcurrency)) : 1;
  let inFlight = 0;
  let disposed = false;
  const waiting: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  const abortControllers = new Map<string, AbortController>();

  const gate: Gate = {
    async acquire(): Promise<void> {
      if (disposed) throw new Error('state disposed');
      if (inFlight < limit) {
        inFlight += 1;
        return;
      }
      return new Promise<void>((resolve, reject) => waiting.push({ resolve, reject }));
    },
    release(): void {
      // 已 dispose 的旧一代不再转交名额，也不再改动计数。
      if (disposed) return;
      const next = waiting.shift();
      if (next) {
        // 名额直接转交，inFlight 不变。
        next.resolve();
        return;
      }
      if (inFlight > 0) inFlight -= 1;
    },
  };

  return {
    gate,
    abortControllers,
    dispose(): void {
      // 先作废闸门并取消所有在途请求，再拒绝等待者 —— 让排队的调用立刻失败，
      // 而不是被唤醒后再去抢一个已经作废的名额。
      disposed = true;
      for (const [, controller] of abortControllers) {
        controller.abort('state disposed');
      }
      abortControllers.clear();

      // 拒绝所有等待者，避免 HMR 后悬空 Promise 或继续发请求。
      const pending = waiting.splice(0);
      for (const waiter of pending) waiter.reject(new Error('state disposed'));
      inFlight = 0;
    },
  };
}
