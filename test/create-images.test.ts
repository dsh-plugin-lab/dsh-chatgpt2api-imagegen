import { describe, it, expect } from 'vitest';
import { createImagesTool, type CreateImagesOutput } from '../src/tools/create-images.js';
import { MAX_IMAGES } from '../src/core/config.js';

const deps = {
  version: '0.1.0',
  resolveApiKey: async () => 'test-key',
  apiKeyRef: 'CHATGPT2API_API_KEY',
  baseUrl: 'http://127.0.0.1:3999/v1',
  outputRoot: '/tmp/imagegen-test',
  maxConcurrency: 4,
  timeoutMs: 1_000,
  maxRetries: 0,
  retryBaseMs: 100,
  maxReferenceBytes: 30 * 1024 * 1024,
  maxRequestBytes: 48 * 1024 * 1024,
  gate: {
    acquire: async () => {},
    release: () => {},
  },
};

const tool = createImagesTool(deps);

/** 直接构造一份结果，绕过真实上游。 */
function renderOutput(
  files: Array<{ path: string; width?: number; height?: number; bytes?: number }>,
) {
  const value: CreateImagesOutput = {
    verdict: '1/1 ok  100ms  concurrency=1',
    results: [{ index: 0, ok: true, route: 'generate', files, ms: 100 }],
    concurrency: 1,
    outputRoot: 'D:\\out',
    elapsedMs: 100,
  };
  const blocks = tool.output!.render!({ jobs: [] } as never, value as never);
  const first = blocks[0]!;
  return first.type === 'text' ? first.text : '';
}

describe('create_images execute 参数校验', () => {
  it('空 jobs 被拒', async () => {
    const out = (await tool.execute({ jobs: [] }, {} as never)) as CreateImagesOutput;
    expect(out.verdict).toContain('jobs 不能为空');
    expect(out.results).toEqual([]);
  });

  it('n 超过 4 被拦在上游调用之前', async () => {
    const out = (await tool.execute(
      { jobs: [{ prompt: 'x', n: 8 }] },
      {} as never,
    )) as CreateImagesOutput;
    expect(out.verdict).toContain('n 必须在 1-4 之间');
    expect(out.results).toEqual([]);
  });

  it('n 小于 1 被拒', async () => {
    const out = (await tool.execute(
      { jobs: [{ prompt: 'x', n: 0 }] },
      {} as never,
    )) as CreateImagesOutput;
    expect(out.verdict).toContain('n 必须在 1-4 之间');
  });

  it('images 超过 2 张不再被硬拒，进入图生图任务', async () => {
    const out = (await tool.execute(
      { jobs: [{ prompt: 'x', images: ['a.png', 'b.png', 'c.png'] }] },
      {} as never,
    )) as CreateImagesOutput;
    expect(out.results).toHaveLength(1);
    expect(out.results[0]!.route).toBe('edit');
    expect(out.results[0]!.ok).toBe(false);
    expect(out.results[0]!.error).toContain('读不到参考图');
    expect(out.verdict).not.toContain('最多 2 张');
  });

  it(`images 超过 ${MAX_IMAGES} 张安全上限被拒`, async () => {
    const images = Array.from({ length: MAX_IMAGES + 1 }, (_, i) => `img-${i}.png`);
    const out = (await tool.execute(
      { jobs: [{ prompt: 'x', images }] },
      {} as never,
    )) as CreateImagesOutput;
    expect(out.verdict).toContain(`最多 ${MAX_IMAGES} 张`);
    expect(out.results).toEqual([]);
  });

  it('concurrency 超出 1-6 被拒', async () => {
    const out = (await tool.execute(
      { jobs: [{ prompt: 'x' }], concurrency: 99 },
      {} as never,
    )) as CreateImagesOutput;
    expect(out.verdict).toContain('concurrency 必须在 1-6 之间');
  });

  it('jobs 超过 8 组被拒', async () => {
    const jobs = Array.from({ length: 9 }, () => ({ prompt: 'x' }));
    const out = (await tool.execute({ jobs }, {} as never)) as CreateImagesOutput;
    expect(out.verdict).toContain('最多 8 组');
  });

  it('缺 Key 文案使用配置的 apiKeyRef 名', async () => {
    const custom = createImagesTool({
      ...deps,
      apiKeyRef: 'MY_IMAGE_KEY',
      resolveApiKey: async () => '',
    });
    const out = (await custom.execute(
      { jobs: [{ prompt: 'x' }] },
      {} as never,
    )) as CreateImagesOutput;
    expect(out.verdict).toContain('MY_IMAGE_KEY');
    expect(out.verdict).not.toContain('CHATGPT2API_API_KEY');
  });
});

describe('create_images render 路径处理', () => {
  it('反斜杠路径转正斜杠', () => {
    const text = renderOutput([{ path: 'D:\\out\\a.png', width: 10, height: 10, bytes: 1024 }]);
    expect(text).not.toContain('\\');
    expect(text).toContain('D:/out/a.png');
  });

  it('Markdown 引用用正斜杠', () => {
    const text = renderOutput([{ path: 'D:\\out\\a.png', width: 10, height: 10 }]);
    expect(text).toContain('![a.png](<D:/out/a.png>)');
  });

  it('outputRoot 也转正斜杠', () => {
    const text = renderOutput([{ path: 'D:\\out\\a.png' }]);
    expect(text).toContain('outputRoot=D:/out');
  });

  it('只产出文本块，不产出图片块', () => {
    const value: CreateImagesOutput = {
      verdict: '1/1 ok',
      results: [{ index: 0, ok: true, route: 'generate', files: [{ path: '/out/a.png' }], ms: 1 }],
      concurrency: 1,
      outputRoot: '/out',
      elapsedMs: 1,
    };
    const blocks = tool.output!.render!({ jobs: [] } as never, value as never);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.type).toBe('text');
  });

  it('绝对路径原样出现在输出里', () => {
    const text = renderOutput([{ path: 'D:/图/助残奔跑/成品.png', width: 1086, height: 1448 }]);
    expect(text).toContain('D:/图/助残奔跑/成品.png');
    expect(text).toContain('![成品.png](<D:/图/助残奔跑/成品.png>)');
  });

  it('失败项渲染错误文本', () => {
    const value = {
      verdict: '0/1 ok',
      results: [{ index: 0, ok: false, route: 'generate' as const, error: '上游超时', ms: 1 }],
      concurrency: 1,
      outputRoot: '/out',
      elapsedMs: 1,
    };
    const first = tool.output.render({ jobs: [] } as never, value as never)[0]!;
    const text = first.type === 'text' ? first.text : '';
    expect(text).toContain('FAIL');
    expect(text).toContain('上游超时');
  });
});
