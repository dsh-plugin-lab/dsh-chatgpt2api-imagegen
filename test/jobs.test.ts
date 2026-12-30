import { describe, it, expect, vi } from 'vitest';
import http from 'node:http';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runJobs, type RunJobsOptions, type SavedFileInfo } from '../src/core/jobs.js';

const { readFileCalls } = vi.hoisted(() => ({ readFileCalls: [] as string[] }));

// 统计 storage.ts 真正调用 readFile 的次数：用于证明超预算时不会读第 2 张及之后的参考图。
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      readFileCalls.push(String(args[0]));
      return actual.readFile(...args);
    }) as typeof actual.readFile,
  };
});

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;

interface MockServer {
  origin: string;
  baseUrl: string;
  requests: Array<{ method: string; url: string; body: string }>;
  setHandler(handler: Handler): void;
  close(): Promise<void>;
}

/** 最小合法 PNG 头，够 extFromBuffer 与 imageSize 识别。 */
function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  buffer[0] = 0x89;
  buffer.write('PNG', 1, 'latin1');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

const PNG_B64 = png(64, 64).toString('base64');

async function startMockServer(): Promise<MockServer> {
  const requests: MockServer['requests'] = [];
  let handler: Handler = (_req, res) => {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"detail":{"error":"404 page not found"}}');
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('mock server 没有拿到端口');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    baseUrl: `${origin}/v1`,
    requests,
    setHandler(next) {
      handler = next;
      requests.length = 0;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

const sseItems =
  (items: unknown[]): Handler =>
  (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': stream-open\n\n');
    res.write(
      `data: ${JSON.stringify({ object: 'image.generation.result', created: 1, data: items })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  };

const makeOptions = (
  server: MockServer,
  outputRoot: string,
  rawJobs: Array<Record<string, unknown>>,
  overrides: Partial<RunJobsOptions> = {},
): RunJobsOptions => ({
  rawJobs,
  defaults: {},
  outputRoot,
  maxReferenceBytes: 30 * 1024 * 1024,
  upstream: {
    apiKey: 'test-key',
    apiKeyRef: 'CHATGPT2API_API_KEY',
    baseUrl: server.baseUrl,
    timeoutMs: 5_000,
    maxRetries: 0,
    retryBaseMs: 10,
    maxRequestBytes: 48 * 1024 * 1024,
  },
  gate: { acquire: async () => {}, release: () => {} },
  gateLimit: 4,
  concurrency: 2,
  ...overrides,
});

describe('runJobs 参考图与请求路由', () => {
  it('超过 2 张参考图时走 /images/edits 并携带全部参考图', async () => {
    const server = await startMockServer();
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-jobs-'));
    try {
      server.setHandler(sseItems([{ b64_json: PNG_B64 }]));
      const refs = [1, 2, 3, 4].map((n) => `data:image/png;base64,${png(n, n).toString('base64')}`);
      const batch = await runJobs(
        makeOptions(server, dir, [{ prompt: 'merge these', images: refs }]),
      );

      expect(batch.results[0]!.ok).toBe(true);
      expect(server.requests).toHaveLength(1);
      expect(server.requests[0]!.url).toBe('/v1/images/edits');
      const body = JSON.parse(server.requests[0]!.body) as {
        prompt?: string;
        images?: string[];
        stream?: boolean;
      };
      expect(body.prompt).toBe('merge these');
      expect(body.stream).toBe(true);
      expect(body.images).toEqual(refs);
      expect(await readdir(dir)).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await server.close();
    }
  });

  it('超过 2 张参考图合计超过 maxRequestBytes 时本地拒绝', async () => {
    const server = await startMockServer();
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-jobs-'));
    try {
      server.setHandler(sseItems([{ b64_json: PNG_B64 }]));
      const refs = [1, 2, 3, 4].map(() => `data:image/png;base64,${'A'.repeat(2048)}`);
      const batch = await runJobs(
        makeOptions(server, dir, [{ prompt: 'too big', images: refs }], {
          upstream: {
            apiKey: 'test-key',
            baseUrl: server.baseUrl,
            timeoutMs: 5_000,
            maxRetries: 0,
            retryBaseMs: 10,
            maxRequestBytes: 1024,
          },
        }),
      );

      expect(batch.results[0]!.ok).toBe(false);
      expect(batch.results[0]!.error).toContain('maxRequestBytes');
      expect(server.requests).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await server.close();
    }
  });

  it('本地大文件累计超 maxRequestBytes 时在读取第 2 张前中止', async () => {
    const server = await startMockServer();
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-jobs-'));
    try {
      server.setHandler(sseItems([{ b64_json: PNG_B64 }]));
      // 每张 300 KiB → base64 后约 400 KiB；上限 500 KiB：第 1 张放得下，第 2 张 stat 即超预算。
      const big = Buffer.alloc(300 * 1024);
      big[0] = 0x89;
      big.write('PNG', 1, 'latin1');
      const ref1 = join(dir, 'ref1.png');
      const ref2 = join(dir, 'ref2.png');
      const ref3 = join(dir, 'ref3.png');
      await Promise.all([writeFile(ref1, big), writeFile(ref2, big), writeFile(ref3, big)]);
      readFileCalls.length = 0;

      const batch = await runJobs(
        makeOptions(server, dir, [{ prompt: 'many big', images: [ref1, ref2, ref3] }], {
          upstream: {
            apiKey: 'test-key',
            baseUrl: server.baseUrl,
            timeoutMs: 5_000,
            maxRetries: 0,
            retryBaseMs: 10,
            maxRequestBytes: 500 * 1024,
          },
        }),
      );

      expect(batch.results[0]!.ok).toBe(false);
      expect(batch.results[0]!.error).toContain('maxRequestBytes');
      expect(readFileCalls).toEqual([ref1]);
      expect(server.requests).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await server.close();
    }
  });
});

describe('runJobs 结果字段透传', () => {
  it('b64_json 的 revised_prompt 透传为 files[].revisedPrompt', async () => {
    const server = await startMockServer();
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-jobs-'));
    try {
      server.setHandler(sseItems([{ b64_json: PNG_B64, revised_prompt: '改写后的提示词' }]));
      const batch = await runJobs(makeOptions(server, dir, [{ prompt: 'a cat' }]));

      expect(batch.results[0]!.ok).toBe(true);
      expect(batch.results[0]!.files![0]!.revisedPrompt).toBe('改写后的提示词');
    } finally {
      await rm(dir, { recursive: true, force: true });
      await server.close();
    }
  });

  it('url 结果的 sourceUrl 与 revisedPrompt 在 files 与 onImageSaved 都透传', async () => {
    const server = await startMockServer();
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-jobs-'));
    try {
      server.setHandler((req, res) => {
        if (req.url === '/img.png') {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(png(32, 32));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': stream-open\n\n');
        res.write(
          `data: ${JSON.stringify({
            object: 'image.generation.result',
            created: 1,
            data: [{ url: `${server.origin}/img.png`, revised_prompt: 'r-url' }],
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
      });
      const savedInfos: SavedFileInfo[] = [];
      const batch = await runJobs(
        makeOptions(server, dir, [{ prompt: 'a cat' }], {
          onImageSaved: (file) => {
            savedInfos.push(file);
          },
        }),
      );

      expect(batch.results[0]!.ok).toBe(true);
      const file = batch.results[0]!.files![0]!;
      expect(file.sourceUrl).toBe(`${server.origin}/img.png`);
      expect(file.revisedPrompt).toBe('r-url');
      expect(file.width).toBe(32);
      expect(file.height).toBe(32);
      expect(savedInfos).toHaveLength(1);
      expect(savedInfos[0]!.sourceUrl).toBe(`${server.origin}/img.png`);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await server.close();
    }
  });
});
