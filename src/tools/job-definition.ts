// job-definition.ts — 把 RunJobsOptions 翻译成 ctx.jobs.start() 能接受的 JobSpec。
//
// 职责：
// - 构造 JobSpec（kind: 'image'、label、outputLimitBytes、run）
// - 在 run() 里调用 core/jobs.ts 的 runJobs
// - 增量输出（每张图落盘后 job.append + updateProgress）
// - 取消支持（AbortController）
//
// 命名注意：构建函数叫 buildImageJobSpec，返回宿主 JobSpec。

// 声明合并：把 'image' 加入宿主 JobKindMap。
// 类型从 @deepseek-ai/dsh-jobs/view 取（叶子包），不是主入口。
declare module '@deepseek-ai/dsh-jobs/view' {
  interface JobKindMap {
    image: 'image';
  }
}

import type { JobHandle, JobHooks, JobSpec } from '@deepseek-ai/dsh-jobs';
import { runJobs, type RunJobsOptions } from '../core/jobs.js';
import { formatReport } from '../core/report.js';

export interface ImageJobMeta {
  /** 作业标签，模型在 job_list 里看到的描述。 */
  label: string;
  /** 作业拥有者（调用方 agent 的 session id），决定谁能读、能杀。 */
  owner?: string;
  /** 创建此作业的工具调用身份，保留在生命周期记录里。 */
  toolCall?: { callId: string; rootCallId: string };
}

/**
 * 构造一份可直接交给 ctx.jobs.start() 的 JobSpec。
 *
 * @param options - 透传给 core/jobs.ts 的 runJobs 执行选项。
 * @param meta - 作业身份（label、owner、toolCall）。
 */
export function buildImageJobSpec(options: RunJobsOptions, meta: ImageJobMeta): JobSpec {
  return {
    kind: 'image',
    label: meta.label,
    // 32 KiB：32 张图的报告约 6.4KB，留足余量。
    outputLimitBytes: 32 * 1024,
    ...(meta.owner ? { owner: meta.owner as never } : {}),
    ...(meta.toolCall ? { toolCall: meta.toolCall as never } : {}),

    run(job: JobHandle): JobHooks {
      const abortController = new AbortController();

      const done = (async () => {
        try {
          const batch = await runJobs({
            ...options,
            signal: abortController.signal,
            onImageSaved: (file, groupIndex, imageIndex) => {
              // 增量输出：每张落盘后追加一行，用户在工具卡片里实时看到缩略图。
              // 路径统一转正斜杠：反斜杠在 Markdown 里是转义符，引用会渲染不出来。
              const path = file.path.replaceAll('\\', '/');
              const dims = file.width && file.height ? `${file.width}x${file.height}` : '?';
              const size = file.bytes ? `${Math.round(file.bytes / 1024)}KB` : '';
              job.append(
                `![img](<${path}>) #${groupIndex + 1}-${imageIndex + 1} ${dims} ${size}\n`,
              );
              job.updateProgress(`#${groupIndex + 1}-${imageIndex + 1} ${dims}`);
            },
          });

          const ok = batch.results.filter((r) => r.ok).length;
          const total = batch.results.length;

          // 取消时 runJobs 不抛异常：它把每个任务收敛成 { ok: false, error: 'cancelled' }。
          // 所以这里要显式看 signal，否则被杀掉的作业会被报成 completed。
          if (abortController.signal.aborted) {
            return {
              status: 'killed' as const,
              detail: `cancelled after ${ok}/${total} ok`,
            };
          }

          return {
            status: 'completed' as const,
            detail: `${ok}/${total} ok`,
            result: formatReport(batch, { root: options.outputRoot }),
          };
        } catch (error) {
          if (abortController.signal.aborted) {
            return { status: 'killed' as const, detail: 'cancelled' };
          }
          return { status: 'failed' as const, detail: (error as Error).message };
        }
      })();

      return {
        cancel(reason?: string) {
          abortController.abort(reason);
        },
        done,
      };
    },
  };
}
