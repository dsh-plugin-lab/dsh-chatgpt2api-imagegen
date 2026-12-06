// 工具层依赖契约。
//
// 注入这些而不是让工具自己读环境：core 层零宿主依赖，工具层也不该知道凭据从哪来。

import type { JobRegistry } from '@deepseek-ai/dsh-jobs';
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';

export interface ToolDeps {
  /**
   * 解析本次调用要用的 API Key。
   *
   * 是函数而不是字符串：凭据可能在运行期被改，每次执行重新解析才不需要重启。
   * 宿主进程里没有 MCP 时代的 env 块，值主要来自凭据库。
   */
  resolveApiKey(): Promise<string>;

  baseUrl: string;
  outputRoot: string;
  maxConcurrency: number;
  timeoutMs: number;
  maxRetries: number;
  retryBaseMs: number;
  maxReferenceBytes: number;

  /**
   * 后台作业服务，由 index.ts 从 ctx.jobs 注入。
   * 缺失时 background: true 退化为同步执行。
   */
  jobs?: JobRegistry;

  /**
   * 附件服务，由 index.ts 从 ctx.attachments 注入。
   * 缺失时工具结果只给路径，不发 ImageBlock。
   */
  attachments?: AttachmentStore;
}
