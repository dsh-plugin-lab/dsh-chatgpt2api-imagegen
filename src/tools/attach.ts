// attach.ts — 图片发布为 ImageBlock。
//
// 职责：
// - 把已落盘的图片存进宿主附件系统
// - 返回 ImageBlock 供模型可见
// - 逐张 best-effort，一张失败不影响其他
//
// 依赖：ctx.attachments（可选，未挂载时降级为纯路径）

import type { Context } from '@deepseek-ai/cordis';
import type { ImageBlock, ContentBlock } from '@deepseek-ai/dsh-llm';

export interface AttachOptions {
  maxImageBlocks?: number; // 最多发几张 ImageBlock，默认 4
}

export interface AttachResult {
  blocks: ContentBlock[];
  attachments: Array<{ path: string; attachmentId?: string }>;
}

/**
 * 把文件路径列表发布为 ImageBlock。
 *
 * @param ctx - Cordis 上下文
 * @param files - 已落盘的文件列表（含 path、bytes、width、height）
 * @param options - 选项
 * @returns ImageBlock 数组 + 附件元信息
 */
export async function publishImages(
  ctx: Context,
  files: Array<{
    path: string;
    bytes?: number;
    width?: number;
    height?: number;
    animated?: boolean;
    frames?: number;
  }>,
  options: AttachOptions = {},
): Promise<AttachResult> {
  const maxBlocks = options.maxImageBlocks ?? 4;
  const blocks: ContentBlock[] = [];
  const attachments: AttachResult['attachments'] = [];

  // 检查附件服务是否可用
  const attachmentsService = ctx.get('attachments') as any;
  const hasAttachments = attachmentsService && typeof attachmentsService.saveImage === 'function';

  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const attachment: { path: string; attachmentId?: string } = { path: file.path };

    // GIF 不发 ImageBlock（模型只看第一帧）
    if (file.animated) {
      attachments.push(attachment);
      continue;
    }

    // 超过上限只给路径
    if (i >= maxBlocks) {
      attachments.push(attachment);
      continue;
    }

    if (hasAttachments) {
      try {
        // 读文件字节
        const { readFile } = await import('node:fs/promises');
        const buffer = await readFile(file.path);

        // 判断 MIME
        const ext = file.path.split('.').pop()?.toLowerCase();
        const mimeMap: Record<string, string> = {
          png: 'image/png',
          jpg: 'image/jpeg',
          jpeg: 'image/jpeg',
          webp: 'image/webp',
          gif: 'image/gif',
        };
        const mediaType = mimeMap[ext ?? ''] ?? 'image/png';

        // 存附件
        const ref = await attachmentsService.saveImage({
          data: buffer,
          mediaType,
          name: file.path.split('/').pop(),
        });

        attachment.attachmentId = ref.attachmentId;

        // 构造 ImageBlock
        const block: ImageBlock = {
          type: 'image',
          attachment: ref,
        };
        blocks.push(block);
      } catch (error) {
        // 存失败降级为纯路径
        console.warn(`[imagegen] 存附件失败 ${file.path}:`, (error as Error).message);
      }
    }

    attachments.push(attachment);
  }

  return { blocks, attachments };
}

/**
 * 把 AttachResult 渲染成 ContentBlock 数组。
 *
 * @param result - publishImages 的返回值
 * @param caption - 可选的标题文字
 * @returns ContentBlock 数组（ImageBlock + 文本摘要）
 */
export function renderAttachments(
  result: AttachResult,
  caption?: string,
): ContentBlock[] {
  const blocks: ContentBlock[] = [];

  if (caption) {
    blocks.push({ type: 'text', text: caption });
  }

  // 添加 ImageBlock
  blocks.push(...result.blocks);

  // 添加路径摘要（给纯文本模型和需要原始文件的用户）
  if (result.attachments.length > 0) {
    const lines = result.attachments.map((a) => {
      const id = a.attachmentId ? ` [${a.attachmentId.slice(0, 8)}]` : '';
      return `- ${a.path}${id}`;
    });
    blocks.push({ type: 'text', text: lines.join('\n') });
  }

  return blocks;
}
