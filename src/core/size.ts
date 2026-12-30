// 画幅：把 (size | resolution + ratio) 归一成 { size, ratio, note }。
//
// 两者都只是「要什么形状」，最终像素由上游决定：
// chatgpt2api 会把比例换算成 image_generation_settings.aspect_ratio 下发，
// 比例缺失时上游自行选择画幅（实测请求 1:1 却回 1672x941），所以必须显式给。

import { ANIMATED_DIRECTIVE, SQUARE_SIZES } from './config.js';

const isSquare = (value: string | undefined): boolean => /^(\d+)x\1$/i.test(String(value ?? ''));

const level = (value: string | undefined): string =>
  String(value ?? '')
    .trim()
    .toLowerCase();

export interface ResolveSizeOptions {
  size?: string | undefined;
  resolution?: string | undefined;
  ratio?: string | undefined;
  animated?: boolean;
}

export interface ResolveSizeResult {
  size: string;
  ratio: string;
  note: string;
}

export function resolveSize({
  size,
  resolution,
  ratio,
  animated = false,
}: ResolveSizeOptions = {}): ResolveSizeResult {
  // 动画 GIF 的尺寸与帧率都由上游决定，像素和比例都无意义。
  if (animated) {
    return {
      size: '',
      ratio: '',
      note: '动画 GIF 由上游决定尺寸（实测约 300~440px），size/resolution/ratio 已忽略。',
    };
  }

  // 显式 size 优先：只有用户点名尺寸时才会走到这里（web 通道上游只把它换算成最近比例；codex 通道原样下发）。
  const explicit = String(size ?? '').trim();
  if (explicit && explicit.toLowerCase() !== 'auto') {
    return {
      size: explicit,
      ratio: '',
      note: isSquare(explicit)
        ? ''
        : `显式尺寸 ${explicit} 非方形：web 通道只把它换算成最接近的 5 档比例（不保证像素、不会变形）；要指定比例建议直接用 ratio。`,
    };
  }

  const wanted = String(ratio ?? '').trim();
  const resolution_ = level(resolution);

  // 方形：仍要声明 1:1，否则上游随机选画幅。web 通道里 resolution 只映射成 size 提示，
  // 上游只取比例，实际像素由上游决定；codex 通道原样下发 size。
  if (!wanted || wanted === '1:1') {
    if (resolution_ && !(resolution_ in SQUARE_SIZES)) {
      return { size: '', ratio: '1:1', note: `未知 resolution=${resolution}，已按 1:1 声明画幅。` };
    }
    return {
      size: resolution_ ? (SQUARE_SIZES[resolution_] ?? '') : '',
      ratio: '1:1',
      note: '',
    };
  }

  // 非方形：只声明比例，像素交给上游。
  return {
    size: '',
    ratio: wanted,
    note: resolution_
      ? `${wanted} 在 web 通道按比例出图，${resolution_} 不作用于非方形，已忽略。`
      : '',
  };
}

export function withAnimated(prompt: string, animated: boolean): string {
  return animated ? `${prompt}\n\n${ANIMATED_DIRECTIVE}` : prompt;
}
