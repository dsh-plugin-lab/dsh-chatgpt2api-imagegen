// 工具层依赖契约。
//
// 注入这些而不是让工具自己读环境：core 层零宿主依赖，工具层也不该知道凭据从哪来。

import type { JobRegistry } from '@deepseek-ai/dsh-jobs';
import type { Gate } from '../core/config.js';

export interface ToolDeps {
  /**
   * 插件版本，从 package.json 读，由 index.ts 注入。
   *
   * 不要在工具层写死版本号：那份数字会随发布漂移，
   * 而 info 工具报出来的版本是用户判断"装的是哪一版"的唯一依据。
   */
  version: string;

  /**
   * 解析本次调用要用的 API Key。
   *
   * 是函数而不是字符串：凭据可能在运行期被改，每次执行重新解析才不需要重启。
   * 宿主进程里没有 MCP 时代的 env 块，值主要来自凭据库。
   */
  resolveApiKey(): Promise<string>;

  /** 凭据引用名（凭据库里的名字，也是环境变量回落名）；用于缺 Key 时的提示文案。 */
  apiKeyRef: string;

  baseUrl: string;
  outputRoot: string;
  maxConcurrency: number;
  timeoutMs: number;
  maxRetries: number;
  retryBaseMs: number;
  maxReferenceBytes: number;
  /** 发往上游的 JSON body 字节上限（含参考图 base64 后的膨胀）。 */
  maxRequestBytes: number;

  /**
   * 进程级并发闸门，由 index.ts 从 state.gate 注入。
   *
   * 必须有：缺了它 maxGlobalConcurrency 就完全失效，多个 agent 同时调用时
   * 上游会收到 N×concurrency 路请求。
   */
  gate: Gate;

  /**
   * 登记一个在途请求的取消句柄，返回注销函数。
   *
   * 用途只有一个：HMR 热重载时让旧实例派出的请求立刻结束，
   * 而不是跑到 10 分钟超时。缺失时功能照常，只是重载会多等一会。
   */
  registerAbort?: (key: string, controller: AbortController) => () => void;

  /**
   * 取宿主后台作业服务。index.ts 注入成 `() => jobService`，每次调用时读。
   *
   * 必须是函数而不是值：ctx.inject 的回调要等一个微任务才跑，而 deps 在
   * ctx.effect 里同步构造——构造时展开的快照永远是 undefined。
   * 缺失时 background: true 明确报错。
   */
  getJobs?: () => JobRegistry | undefined;
}
