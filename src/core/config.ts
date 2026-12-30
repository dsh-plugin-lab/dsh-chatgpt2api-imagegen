// 纯常量：比例、尺寸、分辨率、魔数映射。
// 零 env 读取，零 process 依赖。运行时配置由插件层注入。

/**
 * 上游图片模型白名单。
 *
 * 只有一个可配置名（`config.image_model_name`，默认 `gpt-image-2.6`），
 * `IsImageModel()` 只做字符串相等比较。
 * `auto` 是合法值，会在校验前被替换成配置的默认模型。
 */
export const IMAGE_MODELS = ['auto'];

/**
 * 比例枚举。上游只支持 5 档，未列入的按对数距离就近匹配。
 * 证据：`internal/service/ai.go:488-497`
 */
export const RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16'];

/** 分辨率档（历史参数）：web 通道上游只按比例出图，不改变实际像素；codex 通道原样下发 size。 */
export const RESOLUTIONS = ['1k', '2k', '4k'];

/** 分辨率到 size 字符串的映射（只声明方形意图；web 通道上游只取比例、不保证像素；codex 通道原样下发 size）。 */
export const SQUARE_SIZES: Record<string, string> = {
  '1k': '1024x1024',
  '2k': '2048x2048',
  '4k': '3840x3840',
};

/** size 白名单。web 通道服务端只按它换算比例（就近 5 档），不保证精确像素，也不会变形；codex 通道原样下发 size、忽略 ratio。 */
export const IMAGE_SIZES = [
  'auto',
  '1024x1024',
  '2048x2048',
  '3840x3840',
  '1024x1536',
  '1536x1024',
  '1024x1365',
  '1365x1024',
  '1088x1920',
  '1920x1088',
  '2560x1440',
  '1440x2560',
  '3840x2160',
  '2160x3840',
];

/**
 * 扩展名到 MIME 的映射。键带前导点（`.png`），与 `node:path.extname()` 的输出一致。
 *
 * 这是仓库里唯一的扩展名→MIME 表。工具层不要再自己写一份：
 * 两份表迟早会分叉，而分叉的后果是附件被存成错误的 mediaType。
 */
export const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

/**
 * animated=true 时追加到提示词末尾的硬约束。
 * 实测（2026-11-06，Images 2.6 / free 账号）：上游对这句话服从，
 * 提示词里点明的帧数会兑现（8/10/12/16 帧四组全部验证）。
 */
export const ANIMATED_DIRECTIVE =
  '输出必须是多帧动画 GIF 文件（animated GIF），循环播放，不能是静态图片。若未指定帧数，8-16 帧。';

/** 上游信息，用于 info 工具输出。 */
export const UPSTREAM = {
  name: 'chatgpt2api',
  repo: 'https://github.com/zlZayn/chatgpt2api-go',
  source: 'https://github.com/basketikun/chatgpt2api',
  baseline: '>= 2.2',
};

/** 单次调用的默认模型。`auto` 让服务端决定。 */
export const DEFAULT_MODEL = 'auto';

/** 单次调用的默认并发数。 */
export const DEFAULT_CONCURRENCY = 3;

/** 单次调用的并发上限。 */
export const MAX_CONCURRENCY = 6;

/** 一次工具调用里最多几个任务。 */
export const MAX_JOBS = 8;

/** 单个任务允许的参考图张数上限（插件安全边界，非上游限制；上游 2.2.0 无张数硬限）。 */
export const MAX_IMAGES = 16;

/**
 * 并发闸门接口。
 *
 * 定义在 core 层而不是 state.ts，因为 core/jobs.ts 需要它，而 core 不能反向依赖上层。
 * 实现由 src/state.ts 提供，以参数注入。
 */
export interface Gate {
  acquire(): Promise<void>;
  release(): void;
}
