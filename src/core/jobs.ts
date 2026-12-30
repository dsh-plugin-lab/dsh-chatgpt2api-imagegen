// 任务编排：归一化 → 自动路由 → 并发执行。
//
// 任务带 images 走 /images/edits（图生图），不带走 /images/generations（文生图）。
// 调用方不必判断接口，也不必为了并发派多个子 agent。
//
// 并发分两层：
//   1. 单次调用自己的 worker 池（concurrency 参数）。
//   2. 整个进程共享的在途上游请求闸门（由 state.ts 注入）。
// 第 2 层保证「N 个 agent 各调 1 次」与「1 个 agent 调 1 次带 N 组任务」对上游压力一致。

import { DEFAULT_CONCURRENCY, DEFAULT_MODEL, MAX_CONCURRENCY, type Gate } from './config.js';
import { resolveSize, withAnimated } from './size.js';
import { callUpstream, type CallUpstreamOptions } from './upstream.js';
import { referenceHash, resolveOutput, saveResultItems, toImageReference } from './storage.js';

const fmtBytesLimit = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${bytes} B`;

export interface SavedFileInfo {
  path: string;
  width?: number;
  height?: number;
  bytes?: number;
  animated?: boolean;
  frames?: number;
  sourceUrl?: string;
}

export type OnImageSaved = (file: SavedFileInfo, groupIndex: number, imageIndex: number) => void;

export interface NormalizedJob {
  index: number;
  prompt: string;
  images: string[];
  route: 'generate' | 'edit';
  model: string;
  animated: boolean;
  size: string;
  ratio: string;
  sizeNote: string;
  n: number;
  targetFile: string;
  dir: string;
}

export interface JobResult {
  index: number;
  ok: boolean;
  route: 'generate' | 'edit';
  dir: string;
  files?: Array<SavedFileInfo & { revisedPrompt?: string }>;
  error?: string;
  note?: string;
  ms: number;
}

export interface BatchResult {
  results: JobResult[];
  jobs: NormalizedJob[];
  concurrency: number;
  gate: number;
  ms: number;
}

export interface RunJobsOptions {
  rawJobs: Array<Record<string, unknown>>;
  defaults: Record<string, unknown>;
  outputRoot: string;
  maxReferenceBytes: number;
  upstream: CallUpstreamOptions;
  gate: Gate;
  /** 进程级闸门上限，用于在报告里标注真实并发。 */
  gateLimit: number;
  concurrency?: number;
  signal?: AbortSignal;
  onImageSaved?: OnImageSaved;
}

/** 合并顶层默认值与单个任务，得到一份可直接执行的描述。 */
function normalizeJob(
  raw: Record<string, unknown>,
  defaults: Record<string, unknown>,
  index: number,
  outputRoot: string,
): NormalizedJob {
  const job = { ...defaults, ...raw };

  const prompt = String(job.prompt ?? '').trim();
  if (!prompt) throw new Error(`第 ${index + 1} 个任务缺少 prompt。`);

  const rawImages = Array.isArray(job.images) ? job.images : [job.images];
  const images = rawImages.filter(
    (item): item is string => typeof item === 'string' && item.trim() !== '',
  );

  const size = resolveSize({
    ...(typeof job.size === 'string' ? { size: job.size } : {}),
    ...(typeof job.resolution === 'string' ? { resolution: job.resolution } : {}),
    ...(typeof job.ratio === 'string' ? { ratio: job.ratio } : {}),
    animated: Boolean(job.animated),
  });
  const target = resolveOutput({
    ...(typeof job.output === 'string' ? { output: job.output } : {}),
    outputRoot,
  });

  return {
    index,
    prompt: withAnimated(prompt, Boolean(job.animated)),
    images,
    route: images.length > 0 ? 'edit' : 'generate',
    model: typeof job.model === 'string' && job.model ? job.model : DEFAULT_MODEL,
    animated: Boolean(job.animated),
    size: size.size,
    ratio: size.ratio,
    sizeNote: size.note,
    n: typeof job.n === 'number' && job.n > 0 ? job.n : 1,
    targetFile: target.file,
    dir: target.dir,
  };
}

/** 受全局闸门约束的上游调用。 */
async function callUpstreamLimited(
  gate: Gate,
  payload: Record<string, unknown>,
  path: string,
  upstream: CallUpstreamOptions,
  signal?: AbortSignal,
): Promise<{ data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }> }> {
  await gate.acquire();
  try {
    const result = await callUpstream(payload, path, upstream, signal);
    return result as { data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }> };
  } finally {
    gate.release();
  }
}

/** 执行单个任务。任何异常都收敛成 { ok: false }，不拖垮整批。 */
async function runJob(job: NormalizedJob, options: RunJobsOptions): Promise<JobResult> {
  const startedAt = Date.now();
  const cancelled = (): JobResult => ({
    index: job.index,
    ok: false,
    route: job.route,
    dir: job.dir,
    error: 'cancelled',
    ms: Date.now() - startedAt,
  });

  try {
    if (options.signal?.aborted) return cancelled();

    // 不含参考图的固定 payload：先用它算出整包 body 的固定字节开销。
    const basePayload: Record<string, unknown> = {
      model: job.model,
      prompt: job.prompt,
      n: job.n,
      response_format: 'b64_json',
      ...(job.size ? { size: job.size } : {}),
      ...(job.ratio ? { aspect_ratio: job.ratio } : {}),
    };

    // 参考图顺序处理并逐张扣预算：超限立即中止，不读后续文件、不先分配全部 base64。
    const references: string[] = [];
    if (job.route === 'edit') {
      const limit = options.upstream.maxRequestBytes;
      let remaining: number | undefined;
      if (limit !== undefined) {
        remaining =
          limit - Buffer.byteLength(JSON.stringify({ ...basePayload, images: [], stream: true }));
        if (remaining < 0) {
          throw new Error(
            `请求体固定部分已超过 maxRequestBytes 上限（${fmtBytesLimit(limit)}），请缩短提示词或调大上限`,
          );
        }
      }
      for (const [i, image] of job.images.entries()) {
        if (options.signal?.aborted) return cancelled();
        const reference = await toImageReference(image, {
          maxReferenceBytes: options.maxReferenceBytes,
          ...(remaining !== undefined ? { maxEncodedBytes: remaining } : {}),
        });
        if (remaining !== undefined) {
          // 与最终 body 的字节严格一致：JSON 引号计入，第 2 张起再计 1 字节逗号。
          const encoded = Buffer.byteLength(JSON.stringify(reference), 'utf8') + (i > 0 ? 1 : 0);
          if (encoded > remaining) {
            throw new Error(
              `第 ${i + 1} 张参考图编码后超过剩余请求体预算 ${fmtBytesLimit(remaining)}（maxRequestBytes），请减少参考图数量或先压缩图片`,
            );
          }
          remaining -= encoded;
        }
        references.push(reference);
      }
    }
    const echoHashes = new Set(references.map(referenceHash).filter(Boolean));

    const payload: Record<string, unknown> = {
      ...basePayload,
      ...(job.route === 'edit' ? { images: references } : {}),
    };

    // 走全局闸门，多个工具调用之间共享在途配额。
    const result = await callUpstreamLimited(
      options.gate,
      payload,
      job.route === 'edit' ? '/images/edits' : '/images/generations',
      options.upstream,
      options.signal,
    );

    const { saved, items } = await saveResultItems(result, {
      targetFile: job.targetFile,
      dir: job.dir,
      prefix: job.route === 'edit' ? 'edited' : 'image',
    });

    // 上报每张落盘的图片（供后台作业增量输出）。
    if (options.onImageSaved) {
      for (const [i, file] of saved.entries()) {
        options.onImageSaved(
          {
            path: file.path,
            ...(file.width !== null ? { width: file.width } : {}),
            ...(file.height !== null ? { height: file.height } : {}),
            bytes: file.bytes,
            ...(file.animated !== undefined ? { animated: file.animated } : {}),
            ...(file.frames !== undefined ? { frames: file.frames } : {}),
            ...(file.sourceUrl !== undefined ? { sourceUrl: file.sourceUrl } : {}),
          },
          job.index,
          i,
        );
      }
    }

    // 上游偶尔把参考图原样回传，逐字节比对能识别出来。
    const echoed = saved.filter((file) => echoHashes.has(file.sha256)).length;

    return {
      index: job.index,
      ok: true,
      route: job.route,
      dir: job.dir,
      files: saved.map((file, position) => ({
        path: file.path,
        ...(file.width !== null ? { width: file.width } : {}),
        ...(file.height !== null ? { height: file.height } : {}),
        bytes: file.bytes,
        ...(file.animated !== undefined ? { animated: file.animated } : {}),
        ...(file.frames !== undefined ? { frames: file.frames } : {}),
        ...(file.sourceUrl !== undefined ? { sourceUrl: file.sourceUrl } : {}),
        ...(items[position]?.revised_prompt
          ? { revisedPrompt: items[position].revised_prompt }
          : {}),
      })),
      note: [
        job.sizeNote,
        // 动画任务如实报告产物：出了 .gif 给帧数，没出就明说是静态图，
        // 调用方不用自己打开文件验证。
        job.animated
          ? saved
              .map((file) =>
                file.animated
                  ? `动画 GIF ${file.frames} 帧`
                  : '上游本轮回的是静态图，重发一次通常就出动图',
              )
              .join('；')
          : '',
        echoed > 0 ? `${echoed} 张与参考图字节相同（上游回传原图，提示词未生效），请丢弃重试` : '',
      ]
        .filter(Boolean)
        .join(' '),
      ms: Date.now() - startedAt,
    };
  } catch (error) {
    if (options.signal?.aborted) return cancelled();
    return {
      index: job.index,
      ok: false,
      route: job.route,
      dir: job.dir,
      error: String((error as Error)?.message ?? error),
      ms: Date.now() - startedAt,
    };
  }
}

/** 固定并发池，结果按提交顺序返回。 */
async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < tasks.length) {
      const index = cursor;
      cursor += 1;
      const task = tasks[index];
      if (task) results[index] = await task();
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()));
  return results;
}

/**
 * 跑一批任务。
 * 单个任务归一化失败只让那一个失败，不影响其余任务。
 */
export async function runJobs(options: RunJobsOptions): Promise<BatchResult> {
  const { rawJobs } = options;

  if (!Array.isArray(rawJobs) || rawJobs.length === 0) {
    throw new Error('jobs 不能为空，至少给一个任务。');
  }

  // 归一化阶段就把每个任务的成败定下来，坏任务不连累好任务。
  const prepared = rawJobs.map((raw, index): PreparedEntry => {
    try {
      return { ok: true, job: normalizeJob(raw, options.defaults, index, options.outputRoot) };
    } catch (error) {
      return {
        ok: false,
        failure: {
          index,
          ok: false,
          route: 'generate',
          dir: '',
          error: String((error as Error)?.message ?? error),
          ms: 0,
        },
      };
    }
  });

  const runnable = prepared
    .filter((entry): entry is PreparedJob => entry.ok)
    .map((entry) => entry.job);
  const limit = Math.max(
    1,
    Math.min(Number(options.concurrency) || DEFAULT_CONCURRENCY, MAX_CONCURRENCY, runnable.length),
  );

  const startedAt = Date.now();
  const finished = await runWithConcurrency(
    runnable.map((job) => () => runJob(job, options)),
    limit,
  );

  // 按原始顺序拼回结果。
  const queue = [...finished];
  const results = prepared.map((entry) => (entry.ok ? queue.shift()! : entry.failure));

  const jobs = prepared.filter((entry): entry is PreparedJob => entry.ok).map((entry) => entry.job);
  return {
    results,
    jobs,
    concurrency: limit,
    gate: options.gateLimit,
    ms: Date.now() - startedAt,
  };
}

interface PreparedJob {
  ok: true;
  job: NormalizedJob;
}

interface PreparedFailure {
  ok: false;
  failure: JobResult;
}

type PreparedEntry = PreparedJob | PreparedFailure;
