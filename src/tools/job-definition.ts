// job-definition.ts — 把 BatchResult 翻译成 ctx.jobs 能接受的作业定义。
//
// 职责：
// - 构造作业定义（kind: 'image'、label、outputLimitBytes、run）
// - 在 run() 里调用 core/jobs.ts 的 runJobs
// - 增量输出（每张图落盘后 job.append）
// - 取消支持（AbortController）
//
// 命名注意：类型叫 ImagegenJobDefinition 而非 JobSpec，
// 因为宿主 `@deepseek-ai/dsh-jobs` 已导出同名的 JobSpec，两个共存会 import 混淆。

import type { JobHandle, JobHooks } from '@deepseek-ai/dsh-jobs';
import { runJobs, type RunJobsOptions } from '../core/jobs.js';
import { formatReport } from '../core/report.js';

export interface ImagegenJobDefinition {
  kind: 'image';
  label: string;
  outputLimitBytes?: number;
  run: (job: JobHandle) => JobHooks;
}

export function buildImageJobSpec(options: RunJobsOptions, label: string): ImagegenJobDefinition {
  return {
    kind: 'image',
    label,
    // 32 KiB：32 张图的报告约 6.4KB，留足余量。
    outputLimitBytes: 32 * 1024,
    run(job: JobHandle): JobHooks {
      const abortController = new AbortController();

      const done = (async () => {
        try {
          const batch = await runJobs({
            ...options,
            signal: abortController.signal,
            onImageSaved: (file, groupIndex, imageIndex) => {
              // 增量输出：每张落盘后追加一行，用户在工具卡片里实时看到缩略图。
              const dims = file.width && file.height ? `${file.width}x${file.height}` : '?';
              const size = file.bytes ? `${Math.round(file.bytes / 1024)}KB` : '';
              job.append(
                `![img](<${file.path}>) #${groupIndex + 1}-${imageIndex + 1} ${dims} ${size}`,
              );
            },
          });

          const ok = batch.results.filter((r) => r.ok).length;
          const total = batch.results.length;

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
