// core 层的公开入口。
//
// 存在的理由：package.json 的 "./core" export 指向本文件，让外部消费者
// （未来的 MCP 形态入口、独立测试）能 import 这一层而不必深入具体文件名。
//
// 本层零宿主依赖，所以这个入口也不该出现任何 @deepseek-ai/* 的东西。

export { resolveSize, withAnimated } from './size.js';
export type { ResolveSizeOptions, ResolveSizeResult } from './size.js';

export { runJobs } from './jobs.js';
export type {
  BatchResult,
  JobResult,
  NormalizedJob,
  OnImageSaved,
  RunJobsOptions,
  SavedFileInfo,
} from './jobs.js';

export { formatReport } from './report.js';
export type { FormatReportOptions } from './report.js';

export {
  countGifFrames,
  extFromBuffer,
  imageSize,
  resolveOutput,
  sanitizeName,
  saveResultItems,
  sha256Of,
  toImageReference,
  writeUnique,
} from './storage.js';
export type {
  ResolveOutputOptions,
  SavedFile,
  SaveResultItemsOptions,
  ToImageReferenceOptions,
  UpstreamItem,
} from './storage.js';

export { callUpstream, describeHttpError } from './upstream.js';
export type { CallUpstreamOptions } from './upstream.js';

export {
  ANIMATED_DIRECTIVE,
  DEFAULT_CONCURRENCY,
  DEFAULT_MODEL,
  IMAGE_MIME_BY_EXT,
  IMAGE_MODELS,
  IMAGE_SIZES,
  MAX_CONCURRENCY,
  MAX_IMAGES,
  MAX_JOBS,
  RATIOS,
  RESOLUTIONS,
  SQUARE_SIZES,
  UPSTREAM,
} from './config.js';
export type { Gate } from './config.js';
