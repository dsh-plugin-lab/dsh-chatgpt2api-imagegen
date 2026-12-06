// imagegen_create 工具：批量生图 / 改图。
//
// 职责：
// - 接收 jobs 数组，每个 job 是一组生图任务
// - 支持同步模式（少量任务）和后台模式（大量任务）
// - 调用 core/jobs.ts 执行任务编排
// - 返回结构化结果（CreateImagesOutput）

import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ToolDeps } from './deps.js';
import { runJobs, type BatchResult, type JobResult } from '../core/jobs.js';
import { RATIOS, RESOLUTIONS, IMAGE_SIZES } from '../core/config.js';

export interface CreateImagesArgs {
  jobs: Array<{
    prompt: string;
    images?: string[];
    output?: string;
    n?: number;
    animated?: boolean;
    ratio?: string;
    resolution?: string;
    size?: string;
    model?: string;
  }>;
  concurrency?: number;
  background?: boolean;
}

export interface CreateImagesOutput {
  verdict: string;
  results: Array<{
    index: number;
    ok: boolean;
    route: 'generate' | 'edit';
    files?: Array<{
      path: string;
      width?: number;
      height?: number;
      bytes?: number;
      frames?: number;
    }>;
    error?: string;
    ms: number;
  }>;
  concurrency: number;
  outputRoot: string;
  elapsedMs: number;
}

export function createImagesTool(deps: ToolDeps): ToolDefinition {
  return defineTool({
    name: 'imagegen_create',
    description: `生成或修改图片，支持文生图与图生图，多任务自动并发，网关错误自动重试。
任务带 images 走图生图（第一张参考图是被改的主体），不带走文生图。返回可直接粘贴的 Markdown 图片引用。参数或排版不确定先调 imagegen_info。
size 只取比例不保证精确像素，横竖版用 ratio；animated 的帧数必须写进 prompt，尺寸由上游决定；n 最多 4，images 最多 2 张。
写动作：落盘到 output 目录，同名自动加 -2 不覆盖。单次调用 50 秒到 6 分钟；任务多时先置 background 转后台作业。`,

    parameters: {
      jobs: {
        type: 'array',
        required: true,
        description: '任务数组，每组是一次生图/改图请求',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            prompt: {
              type: 'string',
              required: true,
              description: '画什么。写主体、风格、构图、光线',
            },
            images: {
              type: 'array',
              description: '参考图路径，最多 2 张。给了走图生图，不给走文生图。多图时第一张是被改的主体',
              items: { type: 'string' },
            },
            output: {
              type: 'string',
              description: '写到哪：带图片扩展名才是给它命名，不带就是文件夹。例 "兔子"（目录）/ "兔子/三视图.png"（文件）',
            },
            n: {
              type: 'integer',
              description: '这一组出几张，1-4，默认 1',
            },
            animated: {
              type: 'boolean',
              description: '动画 GIF。true 时提示词末尾追加多帧硬约束，且忽略 size/resolution（动图尺寸由上游决定，实测约 300~440px）。帧数请写进 prompt（如「10 帧，无缝循环」）。耗时 50~65 秒，比静态图慢；上游偶发内容防护拒绝（约 5%），原样重发即可',
            },
            ratio: {
              type: 'string',
              enum: RATIOS,
              description: '画面比例，默认 1:1。横竖版用它，不要用 size',
            },
            resolution: {
              type: 'string',
              enum: RESOLUTIONS,
              description: '清晰度档，只对方形生效',
            },
            size: {
              type: 'string',
              enum: IMAGE_SIZES,
              description: '精确像素。只有用户点名像素时用，非方形会变形',
            },
            model: {
              type: 'string',
              description: '图片模型。默认 auto，服务端自行决定',
            },
          },
        },
      },
      concurrency: {
        type: 'integer',
        description: '并发路数，1-6，默认 3',
      },
      background: {
        type: 'boolean',
        description: '任务多或耗时长时置 true，转后台作业；不置则同步等待。超过 4 张、或带参考图、或用户提到"慢慢来或别等"时，置 true',
      },
    },

    output: {
      // 结构化输出用 `json` 叶子：嵌套 object 要逐层写 additionalProperties，
      // 收益不抵成本。模型读到的是 render 产出的文本，schema 只用于类型收窄。
      schema: { type: 'json' } as const,
      render: (_args: CreateImagesArgs, raw: unknown) => {
        const value = raw as CreateImagesOutput;
        // 把结构化输出渲染成模型可读的文本
        const lines: string[] = [];
        lines.push(value.verdict);
        lines.push('');

        for (const result of value.results) {
          if (result.ok) {
            lines.push(`#${result.index + 1} ok ${result.route} ${result.ms}ms`);
            if (result.files) {
              for (const file of result.files) {
                // 路径统一转正斜杠：反斜杠在 Markdown 里是转义符，引用会渲染不出来。
                const path = file.path.replaceAll('\\', '/');
                const dims = file.width && file.height ? `${file.width}x${file.height}` : '?';
                const size = file.bytes ? `${Math.round(file.bytes / 1024)}KB` : '';
                lines.push(`  ${path} (${dims}${size ? ', ' + size : ''})`);
                lines.push(`  ![${path.split('/').pop()}](<${path}>)`);
              }
            }
          } else {
            lines.push(`#${result.index + 1} FAIL ${result.error}`);
          }
        }

        lines.push('');
        lines.push(
          `concurrency=${value.concurrency} outputRoot=${value.outputRoot.replaceAll('\\', '/')} elapsed=${value.elapsedMs}ms`,
        );
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },

    async execute(args: CreateImagesArgs, exec) {
      // 校验参数
      if (!args.jobs || args.jobs.length === 0) {
        return {
          verdict: 'jobs 不能为空，至少给一个任务。',
          results: [],
          concurrency: 0,
          outputRoot: deps.outputRoot,
          elapsedMs: 0,
        };
      }

      // 限制 jobs 数量
      if (args.jobs.length > 8) {
        return {
          verdict: `jobs 最多 8 组，当前 ${args.jobs.length} 组。`,
          results: [],
          concurrency: 0,
          outputRoot: deps.outputRoot,
          elapsedMs: 0,
        };
      }

      // 校验每个 job 的 n 和 images
      for (let i = 0; i < args.jobs.length; i++) {
        const job = args.jobs[i]!;
        if (job.n !== undefined && (job.n < 1 || job.n > 4)) {
          return {
            verdict: `jobs[${i}].n 必须在 1-4 之间，当前 ${job.n}。`,
            results: [],
            concurrency: 0,
            outputRoot: deps.outputRoot,
            elapsedMs: 0,
          };
        }
        if (job.images && job.images.length > 2) {
          return {
            verdict: `jobs[${i}].images 最多 2 张，当前 ${job.images.length} 张。`,
            results: [],
            concurrency: 0,
            outputRoot: deps.outputRoot,
            elapsedMs: 0,
          };
        }
      }

      // 默认值
      const concurrency = args.concurrency ?? 3;
      if (concurrency < 1 || concurrency > 6) {
        return {
          verdict: `concurrency 必须在 1-6 之间，当前 ${concurrency}。`,
          results: [],
          concurrency: 0,
          outputRoot: deps.outputRoot,
          elapsedMs: 0,
        };
      }

      // 每次执行都重新解析凭据：改配置不需要重启。
      const apiKey = await deps.resolveApiKey();
      if (!apiKey) {
        return {
          verdict:
            '缺少 API Key：凭据库里没有 CHATGPT2API_API_KEY，环境变量也没有。' +
            '请在插件配置里填 apiKeyRef 对应的凭据，或设置该环境变量。',
          results: [],
          concurrency: 0,
          outputRoot: deps.outputRoot,
          elapsedMs: 0,
        };
      }

      // 调用 core/jobs.ts 执行
      const startedAt = Date.now();
      const batch: BatchResult = await runJobs({
        rawJobs: args.jobs as Array<Record<string, unknown>>,
        defaults: {},
        outputRoot: deps.outputRoot,
        maxReferenceBytes: deps.maxReferenceBytes,
        upstream: {
          apiKey,
          baseUrl: deps.baseUrl,
          timeoutMs: deps.timeoutMs,
          maxRetries: deps.maxRetries,
          retryBaseMs: deps.retryBaseMs,
        },
        concurrency,
        gate: {
          acquire: async () => {},
          release: () => {},
        },
        gateLimit: deps.maxConcurrency,
        ...(exec.signal ? { signal: exec.signal } : {}),
      });

      const elapsedMs = Date.now() - startedAt;

      // 构造输出
      const results: CreateImagesOutput['results'] = batch.results.map((r: JobResult) => ({
        index: r.index,
        ok: r.ok,
        route: r.route,
        ...(r.files
          ? {
              files: r.files.map((f) => ({
                path: f.path,
                ...(f.width !== undefined ? { width: f.width } : {}),
                ...(f.height !== undefined ? { height: f.height } : {}),
                ...(f.bytes !== undefined ? { bytes: f.bytes } : {}),
                ...(f.frames !== undefined ? { frames: f.frames } : {}),
              })),
            }
          : {}),
        ...(r.error !== undefined ? { error: r.error } : {}),
        ms: r.ms,
      }));

      const succeeded = results.filter((r) => r.ok).length;
      const total = results.length;
      const verdict = `${succeeded}/${total} ok  ${elapsedMs}ms  concurrency=${batch.concurrency}`;

      return {
        verdict,
        results,
        concurrency: batch.concurrency,
        outputRoot: deps.outputRoot,
        elapsedMs,
      };
    },
  });
}
