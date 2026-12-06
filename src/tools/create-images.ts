// imagegen_create 工具：批量生图 / 改图。
//
// 职责：
// - 接收 jobs 数组，每个 job 是一组生图任务
// - 支持同步模式（少量任务）和后台模式（background: true → ctx.jobs）
// - 落盘的图片存进附件系统，render 阶段发 ImageBlock 给宿主渲染
//
// 为什么图片要在 execute 存、render 发：
// defineTool 的 execute 只能返回纯 JSON 值，ImageBlock 属于 ContentBlock，
// 只能在 output.render 里产出。所以 execute 把附件 ref 塞进返回值。

import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { JobId } from '@deepseek-ai/dsh-jobs';

import type { ToolDeps } from './deps.js';
import { runJobs, type BatchResult, type JobResult } from '../core/jobs.js';
import { RATIOS, RESOLUTIONS, IMAGE_SIZES } from '../core/config.js';
import { buildImageJobSpec } from './job-definition.js';
import {
  imageBlock,
  MAX_IMAGE_BLOCKS,
  saveImageRef,
  serializeRef,
  type SerializedImageRef,
} from './attach.js';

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

// 用 type 而不是 interface：interface 不产生隐式索引签名，
// 而 output.schema 是 {type:'json'}，要求返回值可赋值给 JsonValue。
export type SavedImage = {
  path: string;
  width?: number;
  height?: number;
  bytes?: number;
  frames?: number;
  animated?: boolean;
  /** 附件引用（已摊平），render 阶段转成 ImageBlock。 */
  ref?: SerializedImageRef;
  /** 没发出 ImageBlock 的原因，给用户看。有 ref 时不该有它。 */
  notice?: string;
};

export type CreateImagesOutput = {
  verdict: string;
  results: Array<{
    index: number;
    ok: boolean;
    route: 'generate' | 'edit';
    files?: SavedImage[];
    error?: string;
    ms: number;
  }>;
  concurrency: number;
  outputRoot: string;
  elapsedMs: number;
  /** 后台模式下返回作业 id，前端可轮询 job_output。 */
  jobId?: JobId;
};

/** 把 core 层的文件信息转成带附件引用的输出形态。 */
async function attachFiles(
  deps: ToolDeps,
  files: Array<{
    path: string;
    width?: number;
    height?: number;
    bytes?: number;
    frames?: number;
    animated?: boolean;
  }>,
): Promise<SavedImage[]> {
  const attachments = deps.attachments;

  // 读取要并发：一串 for await 会在 32 张图时多花几十秒。
  // 读盘与 saveImage 都是 IO，并发安全。
  return Promise.all(
    files.map(async (file, index): Promise<SavedImage> => {
      const base: SavedImage = {
        path: file.path,
        ...(file.width !== undefined ? { width: file.width } : {}),
        ...(file.height !== undefined ? { height: file.height } : {}),
        ...(file.bytes !== undefined ? { bytes: file.bytes } : {}),
        ...(file.frames !== undefined ? { frames: file.frames } : {}),
        ...(file.animated !== undefined ? { animated: file.animated } : {}),
      };

      // GIF 不发 ImageBlock（模型只看第一帧），也不值得占附件存储。
      // 超过上限的只给路径，不占模型上下文。
      if (!attachments) {
        // 附件服务未挂载，告诉用户为什么没图。
        base.notice = '附件服务未挂载，图片只保存到磁盘，无法在工具卡片中预览';
      } else if (!file.animated && index < MAX_IMAGE_BLOCKS) {
        const outcome = await saveImageRef(attachments, file.path);
        if (outcome.ok) {
          base.ref = serializeRef(outcome.ref);
        } else {
          // 把失败原因带给用户，否则他们不知道为什么没图。
          base.notice = `附件存储失败：${outcome.reason}`;
        }
      }

      return base;
    }),
  );
}

/** 校验失败时的统一空结果。 */
function reject(deps: ToolDeps, message: string): CreateImagesOutput {
  return {
    verdict: message,
    results: [],
    concurrency: 0,
    outputRoot: deps.outputRoot,
    elapsedMs: 0,
  };
}

export function createImagesTool(deps: ToolDeps): ToolDefinition {
  return defineTool({
    name: 'imagegen_create',
    description: `生成或修改图片，支持文生图与图生图，多任务自动并发，网关错误自动重试。
任务带 images 走图生图（第一张参考图是被改的主体），不带走文生图。返回可直接粘贴的 Markdown 图片引用。
参数或排版不确定先调 imagegen_info。
size 只取比例不保证精确像素，横竖版用 ratio；animated 的帧数必须写进 prompt，尺寸由上游决定；n 最多 4，images 建议 ≤2 张。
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
              description:
                '参考图路径，最多 2 张。给了走图生图，不给走文生图。多图时第一张是被改的主体',
              items: { type: 'string' },
            },
            output: {
              type: 'string',
              description:
                '写到哪：带图片扩展名才是给它命名，不带就是文件夹。支持绝对路径（如 "D:/out/兔子.png"）和相对路径（按输出根解析）。例 "兔子"（目录）/ "D:/out/兔子.png"（绝对路径文件）',
            },
            n: {
              type: 'integer',
              description: '这一组出几张，1-4，默认 1',
            },
            animated: {
              type: 'boolean',
              description:
                '动画 GIF。true 时提示词末尾追加多帧硬约束，且忽略 size/resolution（动图尺寸由上游决定，实测约 300~440px）。帧数请写进 prompt（如「10 帧，无缝循环」）。耗时 50~65 秒，比静态图慢；上游偶发内容防护拒绝（约 5%），原样重发即可',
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
        description:
          '任务多或耗时长时置 true，转后台作业；不置则同步等待。超过 4 张、或带参考图、或用户提到"慢慢来或别等"时，置 true。返回 jobId，之后用 job_output 查进度、job_kill 取消',
      },
    },

    output: {
      // 结构化输出用 `json` 叶子：嵌套 object 要逐层写 additionalProperties，
      // 收益不抵成本。模型读到的是 render 产出的文本，schema 只用于类型收窄。
      schema: { type: 'json' } as const,

      render: (_args: CreateImagesArgs, raw: unknown): ContentBlock[] => {
        const value = raw as CreateImagesOutput;
        const lines: string[] = [value.verdict, ''];
        const blocks: ContentBlock[] = [];

        for (const result of value.results) {
          if (result.ok) {
            lines.push(`#${result.index + 1} ok ${result.route} ${result.ms}ms`);
            for (const file of result.files ?? []) {
              // 路径统一转正斜杠：反斜杠在 Markdown 里是转义符，引用会渲染不出来。
              const path = file.path.replaceAll('\\', '/');
              const dims = file.width && file.height ? `${file.width}x${file.height}` : '?';
              const size = file.bytes ? `${Math.round(file.bytes / 1024)}KB` : '';
              lines.push(`  ${path} (${dims}${size ? ', ' + size : ''})`);
              lines.push(`  ![${path.split('/').pop()}](<${path}>)`);

              // 有附件引用才发 ImageBlock，宿主 tool.call.images slot 会渲染缩略图。
              const block = imageBlock(file.ref);
              if (block) blocks.push(block);

              // 附件存储失败时显示原因，否则用户不知道为什么没图。
              if (file.notice) {
                lines.push(`  notice: ${file.notice}`);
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

        return [{ type: 'text', text: lines.join('\n') }, ...blocks];
      },
    },

    async execute(args: CreateImagesArgs, exec) {
      // —— 参数校验：只拦真正会让上游出错或语义不清的输入 ——
      if (!args.jobs || args.jobs.length === 0) {
        return reject(deps, 'jobs 不能为空，至少给一个任务。');
      }

      if (args.jobs.length > 8) {
        return reject(deps, `jobs 最多 8 组，当前 ${args.jobs.length} 组。`);
      }

      for (const [i, job] of args.jobs.entries()) {
        if (job.n !== undefined && (job.n < 1 || job.n > 4)) {
          return reject(deps, `jobs[${i}].n 必须在 1-4 之间，当前 ${job.n}。`);
        }
        if (job.images && job.images.length > 2) {
          return reject(deps, `jobs[${i}].images 最多 2 张，当前 ${job.images.length} 张。`);
        }
      }

      const concurrency = args.concurrency ?? 3;
      if (concurrency < 1 || concurrency > 6) {
        return reject(deps, `concurrency 必须在 1-6 之间，当前 ${concurrency}。`);
      }

      // —— 凭据：每次执行都重新解析，改凭据不需要重启 ——
      const apiKey = await deps.resolveApiKey();
      if (!apiKey) {
        return reject(
          deps,
          '缺少 API Key：凭据库里没有 CHATGPT2API_API_KEY，环境变量也没有。' +
            '请在插件配置里填 apiKeyRef 对应的凭据，或设置该环境变量。',
        );
      }

      const runOptions = {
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
        // 真正的进程级闸门：多 agent 并发调用时共享在途配额。
        gate: deps.gate,
        gateLimit: deps.maxConcurrency,
      };

      // —— 后台模式：交给 ctx.jobs，立刻返回 jobId ——
      if (args.background === true) {
        if (!deps.jobs) {
          // 宿主没挂 jobs 服务时降级为同步执行，不假装成功。
          return reject(
            deps,
            '宿主没有挂载 jobs 服务，无法转后台；请去掉 background 参数同步执行。',
          );
        }

        const jobId = deps.jobs.start(
          buildImageJobSpec(
            { ...runOptions, ...(exec.signal ? { signal: exec.signal } : {}) },
            {
              label: `imagegen: ${args.jobs.length} 组任务`,
              ...(exec.agent?.id ? { owner: exec.agent.id } : {}),
              toolCall: { callId: exec.callId as string, rootCallId: exec.rootCallId as string },
            },
          ),
        );

        return {
          verdict: `已转后台作业 ${jobId}，共 ${args.jobs.length} 组任务。用 job_output 查进度，job_kill 取消。`,
          results: [],
          concurrency,
          outputRoot: deps.outputRoot,
          elapsedMs: 0,
          jobId,
        };
      }

      // —— 同步模式：直接跑完再返回 ——
      // 登记一个取消句柄，让 HMR 重载能立刻结束在途请求，而不是等 10 分钟超时。
      const controller = new AbortController();
      const unregister = deps.registerAbort?.(`call-${exec.callId}`, controller);
      const signal = exec.signal
        ? AbortSignal.any([exec.signal, controller.signal])
        : controller.signal;

      const startedAt = Date.now();
      let batch: BatchResult;
      try {
        batch = await runJobs({ ...runOptions, signal });
      } finally {
        unregister?.();
      }
      const elapsedMs = Date.now() - startedAt;

      const results: CreateImagesOutput['results'] = [];
      for (const r of batch.results as JobResult[]) {
        results.push({
          index: r.index,
          ok: r.ok,
          route: r.route,
          ...(r.files ? { files: await attachFiles(deps, r.files) } : {}),
          ...(r.error !== undefined ? { error: r.error } : {}),
          ms: r.ms,
        });
      }

      const succeeded = results.filter((r) => r.ok).length;
      const total = results.length;

      return {
        verdict: `${succeeded}/${total} ok  ${elapsedMs}ms  concurrency=${batch.concurrency}`,
        results,
        concurrency: batch.concurrency,
        outputRoot: deps.outputRoot,
        elapsedMs,
      };
    },
  });
}
