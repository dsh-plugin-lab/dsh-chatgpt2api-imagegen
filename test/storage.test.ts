import { describe, it, expect } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  extFromBuffer,
  imageSize,
  countGifFrames,
  sanitizeName,
  resolveOutput,
  writeUnique,
  referenceHash,
  sha256Of,
  toImageReference,
} from '../src/core/storage.js';

/** 最小合法 PNG 头（足够 extFromBuffer 与 imageSize 识别）。 */
function pngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33);
  buf[0] = 0x89;
  buf.write('PNG', 1, 'latin1');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

describe('extFromBuffer', () => {
  it('识别 PNG', () => {
    expect(extFromBuffer(pngHeader(10, 10))).toBe('.png');
  });

  it('识别 JPEG', () => {
    const buf = Buffer.alloc(12);
    buf[0] = 0xff;
    buf[1] = 0xd8;
    buf[2] = 0xff;
    expect(extFromBuffer(buf)).toBe('.jpg');
  });

  it('识别 GIF', () => {
    const buf = Buffer.alloc(13);
    buf.write('GIF', 0, 'latin1');
    expect(extFromBuffer(buf)).toBe('.gif');
  });

  it('识别 WebP', () => {
    const buf = Buffer.alloc(13);
    buf.write('RIFF', 0, 'latin1');
    buf.write('WEBP', 8, 'latin1');
    expect(extFromBuffer(buf)).toBe('.webp');
  });

  it('太短或未知返回空串', () => {
    expect(extFromBuffer(Buffer.alloc(5))).toBe('');
    expect(extFromBuffer(Buffer.alloc(20))).toBe('');
  });
});

describe('imageSize', () => {
  it('读 PNG 宽高', () => {
    expect(imageSize(pngHeader(1024, 768))).toEqual({ width: 1024, height: 768 });
  });

  it('未知格式返回 null', () => {
    expect(imageSize(Buffer.alloc(30))).toBeNull();
  });
});

describe('countGifFrames', () => {
  it('数出 Graphic Control Extension 数量', () => {
    const header = Buffer.alloc(13);
    header.write('GIF', 0, 'latin1');
    const marker = Buffer.from([0x21, 0xf9, 0x04]);
    const buf = Buffer.concat([header, marker, marker, marker]);
    expect(countGifFrames(buf)).toBe(3);
  });

  it('非 GIF 返回 0', () => {
    expect(countGifFrames(pngHeader(10, 10))).toBe(0);
  });
});

describe('sanitizeName', () => {
  it('去掉路径分隔符与 Windows 非法字符', () => {
    expect(sanitizeName('a/b\\c:d*e?f"g<h>i|j')).toBe('abcdefghij');
  });

  it('去掉首尾点与空格', () => {
    expect(sanitizeName('  ..name..  ')).toBe('name');
  });

  it('去掉控制字符', () => {
    expect(sanitizeName('a\u0000b\u001fc')).toBe('abc');
  });
});

describe('resolveOutput', () => {
  const root = '/tmp/output-root';

  it('省略时落输出根', () => {
    expect(resolveOutput({ outputRoot: root })).toEqual({ file: '', dir: root });
  });

  it('末尾斜杠视为目录', () => {
    const result = resolveOutput({ output: 'rabbit/', outputRoot: root });
    expect(result.file).toBe('');
    expect(result.dir).toMatch(/rabbit$/);
  });

  it('图片扩展名视为文件', () => {
    const result = resolveOutput({ output: 'rabbit/a.png', outputRoot: root });
    expect(result.file).toMatch(/rabbit[/\\]a\.png$/);
  });

  it('无扩展名视为目录', () => {
    const result = resolveOutput({ output: 'rabbit', outputRoot: root });
    expect(result.file).toBe('');
    expect(result.dir).toMatch(/rabbit$/);
  });

  it('非图片扩展名视为目录', () => {
    const result = resolveOutput({ output: 'v1.2', outputRoot: root });
    expect(result.file).toBe('');
  });

  it('相对路径不许爬出输出根', () => {
    expect(() => resolveOutput({ output: '../escaped.png', outputRoot: root })).toThrow();
    expect(() => resolveOutput({ output: '../escaped', outputRoot: root })).toThrow();
  });

  it('以 .. 开头的合法相对名不被误判越界', () => {
    const result = resolveOutput({ output: '..rabbit', outputRoot: root });
    expect(result.file).toBe('');
    expect(result.dir).toMatch(/[\\/]\.\.rabbit$/);
  });

  it('多级相对路径真正越界仍被拒', () => {
    expect(() => resolveOutput({ output: 'a/../../escaped.png', outputRoot: root })).toThrow();
    expect(() => resolveOutput({ output: '..', outputRoot: root })).toThrow();
  });
});

describe('writeUnique', () => {
  it('撞名时自动退化，不覆盖已有文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-test-'));
    try {
      const first = await writeUnique(dir, 'img', '.png', Buffer.from('a'));
      const second = await writeUnique(dir, 'img', '.png', Buffer.from('b'));
      expect(first).not.toBe(second);
      expect(second).toContain('-2');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('referenceHash', () => {
  it('对 data URL 取字节哈希', () => {
    const payload = Buffer.from('hello');
    const ref = `data:image/png;base64,${payload.toString('base64')}`;
    expect(referenceHash(ref)).toBe(sha256Of(payload));
  });

  it('非 data URL 返回空串', () => {
    expect(referenceHash('https://example.com/a.png')).toBe('');
  });
});

describe('toImageReference', () => {
  async function withPng(
    buffer: Buffer,
    fn: (file: string, dir: string) => Promise<void>,
  ): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-ref-'));
    try {
      const file = join(dir, 'ref.png');
      await writeFile(file, buffer);
      await fn(file, dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it('本地图片转 data: URL', async () => {
    const png = pngHeader(10, 10);
    await withPng(png, async (file) => {
      const ref = await toImageReference(file, { maxReferenceBytes: 1024 * 1024 });
      expect(ref).toBe(`data:image/png;base64,${png.toString('base64')}`);
    });
  });

  it('本地文件编码后超剩余预算时在读取前拒绝', async () => {
    await withPng(Buffer.alloc(2048), async (file) => {
      await expect(
        toImageReference(file, { maxReferenceBytes: 1024 * 1024, maxEncodedBytes: 1000 }),
      ).rejects.toThrow(/maxRequestBytes/);
    });
  });

  it('data: 引用超剩余预算时拒绝', async () => {
    const ref = `data:image/png;base64,${'A'.repeat(500)}`;
    await expect(
      toImageReference(ref, { maxReferenceBytes: 1024 * 1024, maxEncodedBytes: 100 }),
    ).rejects.toThrow(/maxRequestBytes/);
  });

  it('超过 maxReferenceBytes 的文案用 MiB', async () => {
    await withPng(Buffer.alloc(2048), async (file) => {
      await expect(toImageReference(file, { maxReferenceBytes: 1024 })).rejects.toThrow(
        /MiB 超过 .* MiB 上限/,
      );
    });
  });
});
