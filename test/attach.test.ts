import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import {
  baseName,
  saveImageRef,
  serializeRef,
  imageBlock,
  MAX_IMAGE_BLOCKS,
} from '../src/tools/attach.js';

/** 构造一个假的 AttachmentStore，只实现 saveImage 方法。 */
function fakeAttachments(
  impl: (input: {
    data: Uint8Array;
    mediaType: string;
    name?: string;
  }) => Promise<ImageAttachmentRef>,
): AttachmentStore {
  return {
    saveImage: impl,
  } as AttachmentStore;
}

/** 构造一个合法的 ImageAttachmentRef。 */
function makeRef(overrides: Partial<ImageAttachmentRef> = {}): ImageAttachmentRef {
  return {
    attachmentId: 'test-id-123' as ImageAttachmentRef['attachmentId'],
    mediaType: 'image/png',
    bytes: 100,
    width: 64,
    height: 64,
    ...overrides,
  };
}

describe('baseName', () => {
  it('Windows 反斜杠路径取文件名', () => {
    expect(baseName('D:\\out\\兔子\\a.png')).toBe('a.png');
  });

  it('正斜杠路径取文件名', () => {
    expect(baseName('/out/a.webp')).toBe('a.webp');
  });

  it('无分隔符直接返回', () => {
    expect(baseName('a.png')).toBe('a.png');
  });
});

describe('saveImageRef', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = (await mkdir(join(tmpdir(), 'imagegen-attach-test-'), { recursive: true })) as string;
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('成功路径：fake attachments 收到正确的参数并返回 ref', async () => {
    const filePath = join(tempDir, 'test.png');
    await writeFile(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47])); // PNG 头

    const captured = { data: null as Uint8Array | null, mediaType: '', name: '' };
    const expectedRef = makeRef();

    const attachments = fakeAttachments(async (input) => {
      captured.data = input.data;
      captured.mediaType = input.mediaType;
      captured.name = input.name ?? '';
      return expectedRef;
    });

    const result = await saveImageRef(attachments, filePath);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ref).toBe(expectedRef);
    }
    expect(captured.data).toBeInstanceOf(Uint8Array);
    expect(captured.data!.length).toBe(4);
    expect(captured.mediaType).toBe('image/png');
    expect(captured.name).toBe('test.png');
  });

  it('按扩展名映射 mediaType：png', async () => {
    const filePath = join(tempDir, 'img.png');
    await writeFile(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const captured = { mediaType: '' };
    const attachments = fakeAttachments(async (input) => {
      captured.mediaType = input.mediaType;
      return makeRef();
    });

    await saveImageRef(attachments, filePath);
    expect(captured.mediaType).toBe('image/png');
  });

  it('按扩展名映射 mediaType：webp', async () => {
    const filePath = join(tempDir, 'img.webp');
    await writeFile(filePath, Buffer.from('RIFF....WEBP'));

    const captured = { mediaType: '' };
    const attachments = fakeAttachments(async (input) => {
      captured.mediaType = input.mediaType;
      return makeRef({ mediaType: 'image/webp' });
    });

    await saveImageRef(attachments, filePath);
    expect(captured.mediaType).toBe('image/webp');
  });

  it('按扩展名映射 mediaType：jpg', async () => {
    const filePath = join(tempDir, 'img.jpg');
    await writeFile(filePath, Buffer.from([0xff, 0xd8, 0xff]));

    const captured = { mediaType: '' };
    const attachments = fakeAttachments(async (input) => {
      captured.mediaType = input.mediaType;
      return makeRef({ mediaType: 'image/jpeg' });
    });

    await saveImageRef(attachments, filePath);
    expect(captured.mediaType).toBe('image/jpeg');
  });

  it('按扩展名映射 mediaType：gif', async () => {
    const filePath = join(tempDir, 'img.gif');
    await writeFile(filePath, Buffer.from('GIF89a'));

    const captured = { mediaType: '' };
    const attachments = fakeAttachments(async (input) => {
      captured.mediaType = input.mediaType;
      return makeRef({ mediaType: 'image/gif' });
    });

    await saveImageRef(attachments, filePath);
    expect(captured.mediaType).toBe('image/gif');
  });

  it('失败路径：saveImage 抛错时返回 ok: false 带原因', async () => {
    const filePath = join(tempDir, 'fail.png');
    await writeFile(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const attachments = fakeAttachments(async () => {
      throw new Error('模拟存储失败');
    });

    const result = await saveImageRef(attachments, filePath);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('模拟存储失败');
    }
  });

  it('未知扩展名返回 ok: false 带原因，不读盘', async () => {
    const filePath = join(tempDir, 'img.unknown');
    await writeFile(filePath, Buffer.from([0x00, 0x01, 0x02]));

    let called = false;
    const attachments = fakeAttachments(async () => {
      called = true;
      return makeRef();
    });

    const result = await saveImageRef(attachments, filePath);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('不认识的扩展名');
    }
    expect(called).toBe(false);
  });
});

describe('serializeRef', () => {
  it('输出字段齐全', () => {
    const ref = makeRef({
      attachmentId: 'abc-123' as ImageAttachmentRef['attachmentId'],
      mediaType: 'image/webp',
      bytes: 2048,
      width: 800,
      height: 600,
      name: 'test.webp',
    });

    const serialized = serializeRef(ref);

    expect(serialized).toEqual({
      attachmentId: 'abc-123',
      mediaType: 'image/webp',
      bytes: 2048,
      width: 800,
      height: 600,
      name: 'test.webp',
    });
  });

  it('name 缺席时不出现该键', () => {
    const ref = makeRef({
      attachmentId: 'xyz-789' as ImageAttachmentRef['attachmentId'],
      mediaType: 'image/png',
      bytes: 1024,
      width: 512,
      height: 512,
    });
    delete ref.name;

    const serialized = serializeRef(ref);

    expect(serialized).toEqual({
      attachmentId: 'xyz-789',
      mediaType: 'image/png',
      bytes: 1024,
      width: 512,
      height: 512,
    });
    expect('name' in serialized).toBe(false);
  });
});

describe('imageBlock', () => {
  it('undefined 入参返回 undefined', () => {
    expect(imageBlock(undefined)).toBeUndefined();
  });

  it('有 ref 时返回 {type: "image", attachment}', () => {
    const ref = {
      attachmentId: 'block-test',
      mediaType: 'image/png',
      bytes: 500,
      width: 100,
      height: 100,
    };

    const block = imageBlock(ref);

    expect(block).toEqual({
      type: 'image',
      attachment: ref,
    });
  });
});

describe('MAX_IMAGE_BLOCKS', () => {
  it('值是 4', () => {
    expect(MAX_IMAGE_BLOCKS).toBe(4);
  });
});
