// 插件实例级状态：并发闸门、AbortController 表。
// 全部由 ctx.effect() 管理生命周期，HMR 重载时安全销毁重建。

// Gate 接口定义在 core/config.ts（core 层需要它但不能反向依赖这里），此处 re-export。
import type { Gate } from './core/config.js';

export type { Gate };

export interface State {
  gate: Gate;
  abortControllers: Map<string, AbortController>;
  dispose(): void;
}

export interface CreateStateOptions {
  maxConcurrency: number;
}

export function createState({ maxConcurrency }: CreateStateOptions): State {
  let inFlight = 0;
  const waiting: Array<() => void> = [];
  const abortControllers = new Map<string, AbortController>();

  const gate: Gate = {
    async acquire(): Promise<void> {
      if (inFlight < maxConcurrency) {
        inFlight += 1;
        return;
      }
      return new Promise<void>((resolve) => waiting.push(resolve));
    },
    release(): void {
      const next = waiting.shift();
      if (next) {
        // 名额直接转交，inFlight 不变。
        next();
        return;
      }
      inFlight -= 1;
    },
  };

  return {
    gate,
    abortControllers,
    dispose(): void {
      // 释放所有等待者，避免 HMR 后悬空 Promise。
      for (const resolve of waiting) resolve();
      waiting.length = 0;
      inFlight = 0;

      // 取消所有在途请求。
      for (const [, controller] of abortControllers) {
        controller.abort('state disposed');
      }
      abortControllers.clear();
    },
  };
}
