// 工具层规则：每个工具一个文件，execute 绝不 throw。
// 共享助手放 shared.ts，工具文件里不许出现第二份。
// 工具只声明工作量档（'quick' | 'schemaDump'），预算由 lib/timeouts.ts 取。

export interface ToolDeps {
  // 运行时依赖，由 index.ts 注入
  apiKey: string;
  baseUrl: string;
  outputRoot: string;
  maxConcurrency: number;
  timeoutMs: number;
  maxRetries: number;
  retryBaseMs: number;
  maxReferenceBytes: number;
}
