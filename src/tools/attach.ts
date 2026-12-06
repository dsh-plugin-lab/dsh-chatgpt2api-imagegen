// attach.ts — 把已落盘的图片存进宿主附件系统。
//
// 职责：
// - 读文件字节 → ctx.attachments.saveImage() → ImageAttachmentRef
// - 逐张 best-effort，一张失败不影响其他
// - 失败时**保留原因**：用户看不到图时必须知道为什么
//
// 为什么这里只返回 ref、不返回 ImageBlock：
// defineTool 的 execute 只能返回纯 JSON 值，ImageBlock 是 ContentBlock，
// 只能在 output.render 里产出。所以 execute 阶段把 ref 塞进返回值，
// render 阶段再用 imageBlock() 转成宿主能渲染的块。

import { basename, extname } from 'node:path';
import type {
  AttachmentStore,
  ImageAttachmentRef,
  ImageMediaType,
} from '@deepseek-ai/dsh-attachment';
import type { ImageBlock } from '@deepseek-ai/dsh-llm';

import { ATTACHABLE_MIME, IMAGE_MIME_BY_EXT } from '../core/config.js';

/** 一次调用最多发几张 ImageBlock。超过的只给路径，不占模型上下文。 */
export const MAX_IMAGE_BLOCKS = 4;

/** 从路径里取文件名，兼容正反斜杠。 */
export { basename as baseName };

/** 存附件的两种结局。失败时带上原因，才能告诉用户为什么没图。 */
export type SaveOutcome = { ok: true; ref: ImageAttachmentRef } | { ok: false; reason: string };

/**
 * 把一张落盘图片存进附件系统。
 *
 * @param attachments - 宿主附件服务（ctx.attachments）。
 * @param path - 图片绝对路径。
 * @returns 成功带 ref，失败带原因；两者都不抛。
 */
export async function saveImageRef(
  attachments: AttachmentStore,
  path: string,
): Promise<SaveOutcome> {
  // 不接受的格式不必读盘：读了也存不进去。
  const mime = IMAGE_MIME_BY_EXT[extname(path).toLowerCase()];
  if (!mime) return { ok: false, reason: `不认识的扩展名 ${extname(path) || '（无）'}` };
  if (!ATTACHABLE_MIME.has(mime)) return { ok: false, reason: `附件服务不接受 ${mime}` };

  try {
    const { readFile } = await import('node:fs/promises');
    const buffer = await readFile(path);

    const ref = await attachments.saveImage({
      data: new Uint8Array(buffer),
      mediaType: mime as ImageMediaType,
      name: basename(path),
    });

    return { ok: true, ref };
  } catch (error) {
    // 最常见的原因是超出宿主 maxImageBytes / maxImagePixels。
    // 原样带上宿主的话，比笼统的「存失败」有用得多。
    return { ok: false, reason: (error as Error)?.message ?? String(error) };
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
