// attach.ts — 把已落盘的图片存进宿主附件系统。
//
// 职责：
// - 读文件字节 → ctx.attachments.saveImage() → ImageAttachmentRef
// - 逐张 best-effort，一张失败不影响其他
//
// 为什么这里只返回 ref、不返回 ImageBlock：
// defineTool 的 execute 只能返回纯 JSON 值，ImageBlock 是 ContentBlock，
// 只能在 output.render 里产出。所以 execute 阶段把 ref 塞进返回值，
// render 阶段再用 imageBlock() 转成宿主能渲染的块。

import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { ImageBlock } from '@deepseek-ai/dsh-llm';

/** 文件扩展名 → MIME。上游实际返回 WebP 而非 PNG，后缀跟着真实格式。 */
const MIME_MAP: Record<string, 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** 一次调用最多发几张 ImageBlock。超过的只给路径，不占模型上下文。 */
export const MAX_IMAGE_BLOCKS = 4;

/** 从路径里取文件名，兼容正反斜杠。 */
export function baseName(path: string): string {
  return path.split(/[/\\]/).pop() ?? path;
}

/**
 * 把一张落盘图片存进附件系统。
 *
 * @param attachments - 宿主附件服务（ctx.attachments）。
 * @param path - 图片绝对路径。
 * @returns 附件引用；失败时返回 undefined（调用方降级为纯路径）。
 */
export async function saveImageRef(
  attachments: AttachmentStore,
  path: string,
): Promise<ImageAttachmentRef | undefined> {
  try {
    const { readFile } = await import('node:fs/promises');
    const buffer = await readFile(path);

    const ext = baseName(path).split('.').pop()?.toLowerCase() ?? '';
    const mediaType = MIME_MAP[ext] ?? 'image/png';

    return await attachments.saveImage({
      data: new Uint8Array(buffer),
      mediaType,
      name: baseName(path),
    });
  } catch {
    // 存失败降级为纯路径，不拖垮整批。
    return undefined;
  }
}

/**
 * 附件引用的 JSON 形态。
 *
 * 为什么不用 ImageAttachmentRef 直接当返回值：
 * defineTool 的 output.schema 是 `{type:'json'}`，要求返回值可 JSON 化；
 * 而 ImageAttachmentRef 的 attachmentId 是 branded 类型，类型上不满足 JsonValue。
 * 运行时品牌标记只是 string，所以这里显式摊平成普通对象。
 */
export type SerializedImageRef = {
  attachmentId: string;
  mediaType: string;
  bytes: number;
  width: number;
  height: number;
  name?: string;
};

/** 把附件引用摊平成可 JSON 化的形状。 */
export function serializeRef(ref: ImageAttachmentRef): SerializedImageRef {
  return {
    attachmentId: ref.attachmentId as string,
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...(ref.name !== undefined ? { name: ref.name } : {}),
  };
}

/**
 * 把附件引用转成宿主能渲染的 ImageBlock。
 *
 * 宿主 `dsh-client-ui-attachment` 注册了 `tool.call.images` slot，
 * 从工具结果的 content 里读 `{type:'image', attachment}` 块并显示缩略图。
 *
 * @param ref - 附件引用；缺席时返回 undefined。
 */
export function imageBlock(ref: SerializedImageRef | undefined): ImageBlock | undefined {
  // 摊平后的对象在运行时与 ImageAttachmentRef 结构一致，品牌标记只是类型层的事。
  return ref === undefined
    ? undefined
    : { type: 'image', attachment: ref as unknown as ImageAttachmentRef };
}
