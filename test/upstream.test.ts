import { describe, it, expect } from 'vitest';
import http from 'node:http';

import { callUpstream, type CallUpstreamOptions } from '../src/core/upstream.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;

interface MockServer {
  baseUrl: string;
  requests: Array<{ url: string; authorization?: string; body: string }>;
  setHandler(handler: Handler): void;
  close(): Promise<void>;
}

async function startMockServer(): Promise<MockServer> {
  const requests: MockServer['requests'] = [];
  let handler: Handler = (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: [DONE]\n\n');
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => {
      requests.push({
        url: req.url ?? '',
        ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
        body,
      });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('mock server 没有拿到端口');
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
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

const okSse =
  (
    items: Array<{ b64_json?: string; url?: string; revised_prompt?: string }> = [
      { b64_json: 'QUJD' },
    ],
  ): Handler =>
  (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': stream-open\n\n');
    res.write(
      `data: ${JSON.stringify({ object: 'image.generation.result', created: 1, data: items })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  };

const hangSse: Handler = (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(': stream-open\n\n');
};

const options = (
  server: MockServer,
  overrides: Partial<CallUpstreamOptions> = {},
): CallUpstreamOptions => ({
  apiKey: 'test-key',
  baseUrl: server.baseUrl,
  timeoutMs: 5_000,
  maxRetries: 0,
  retryBaseMs: 10,
  ...overrides,
});

describe('callUpstream 请求体上限', () => {
  it('超过 maxRequestBytes 时本地拒绝且不发请求', async () => {
    const server = await startMockServer();
    try {
      server.setHandler(okSse());
      const payload = {
        prompt: 'x',
        images: [`data:image/png;base64,${'A'.repeat(2048)}`],
      };
      const bodyBytes = Buffer.byteLength(JSON.stringify({ ...payload, stream: true }), 'utf8');

      await expect(
        callUpstream(payload, '/images/edits', options(server, { maxRequestBytes: bodyBytes - 1 })),
      ).rejects.toThrow(/maxRequestBytes/);
      expect(server.requests).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('正好等于上限时放行，data:/http 引用按实际字节计', async () => {
    const server = await startMockServer();
    try {
      server.setHandler(okSse());
      const payload = {
        prompt: 'x',
        images: ['https://example.com/a.png', `data:image/png;base64,${'A'.repeat(1024)}`],
      };
      const bodyBytes = Buffer.byteLength(JSON.stringify({ ...payload, stream: true }), 'utf8');

      const result = await callUpstream(
        payload,
        '/images/edits',
        options(server, { maxRequestBytes: bodyBytes }),
      );

      expect(result).toMatchObject({ object: 'list' });
      expect(server.requests).toHaveLength(1);
      expect(JSON.parse(server.requests[0]!.body)).toMatchObject({ prompt: 'x', stream: true });
    } finally {
      await server.close();
    }
  });

  it('超限文案使用 MiB', async () => {
    const server = await startMockServer();
    try {
      server.setHandler(okSse());
      const payload = { prompt: 'x', pad: 'A'.repeat(2 * 1024 * 1024) };
      await expect(
        callUpstream(
          payload,
          '/images/generations',
          options(server, { maxRequestBytes: 1024 * 1024 }),
        ),
      ).rejects.toThrow(/超过上限 1\.0 MiB（maxRequestBytes）/);
      expect(server.requests).toHaveLength(0);
    } finally {
      await server.close();
    }
  });
});

describe('callUpstream 超时与取消', () => {
  it('AbortSignal.timeout 的 TimeoutError 映射为中文超时提示', async () => {
    const server = await startMockServer();
    try {
      server.setHandler(hangSse);
      await expect(
        callUpstream({ prompt: 'x' }, '/images/generations', options(server, { timeoutMs: 120 })),
      ).rejects.toThrow(/上游超时（\d+s）。图生图单张 2 到 6 分钟属正常/);
    } finally {
      await server.close();
    }
  });

  it('外部取消返回 cancelled', async () => {
    const server = await startMockServer();
    try {
      server.setHandler(hangSse);
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 30);
      await expect(
        callUpstream(
          { prompt: 'x' },
          '/images/generations',
          options(server, { timeoutMs: 5_000 }),
          controller.signal,
        ),
      ).rejects.toThrow(/^cancelled$/);
    } finally {
      await server.close();
    }
  });

  it('已取消的 signal 直接返回 cancelled', async () => {
    const server = await startMockServer();
    try {
      server.setHandler(okSse());
      const controller = new AbortController();
      controller.abort();
      await expect(
        callUpstream({ prompt: 'x' }, '/images/generations', options(server), controller.signal),
      ).rejects.toThrow(/^cancelled$/);
    } finally {
      await server.close();
    }
  });

  it('重试退避可被外部 signal 立刻打断', async () => {
    const server = await startMockServer();
    try {
      const controller = new AbortController();
      server.setHandler((_req, res) => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'upstream boom' } }));
        setTimeout(() => controller.abort(), 30);
      });
      const started = Date.now();
      await expect(
        callUpstream(
          { prompt: 'x' },
          '/images/generations',
          options(server, { maxRetries: 2, retryBaseMs: 5_000 }),
          controller.signal,
        ),
      ).rejects.toThrow(/^cancelled$/);
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(server.requests).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
});

describe('callUpstream 请求构造', () => {
  it('baseUrl 尾斜杠被去掉，请求路径不出现 //', async () => {
    const server = await startMockServer();
    try {
      server.setHandler(okSse());
      await callUpstream(
        { prompt: 'x' },
        '/images/generations',
        options(server, { baseUrl: `${server.baseUrl}/` }),
      );
      expect(server.requests[0]!.url).toBe('/v1/images/generations');
    } finally {
      await server.close();
    }
  });

  it('缺 Key 文案使用配置的 apiKeyRef 名且不发请求', async () => {
    const server = await startMockServer();
    try {
      await expect(
        callUpstream(
          { prompt: 'x' },
          '/images/generations',
          options(server, { apiKey: '', apiKeyRef: 'MY_IMAGE_KEY' }),
        ),
      ).rejects.toThrow(/MY_IMAGE_KEY/);
      expect(server.requests).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('502 退避后重试成功并解析 SSE 信封', async () => {
    const server = await startMockServer();
    try {
      server.setHandler((req, res) => {
        if (server.requests.length === 1) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'upstream boom' } }));
          return;
        }
        okSse()(req, res, '');
      });
      const result = await callUpstream(
        { prompt: 'x' },
        '/images/generations',
        options(server, { maxRetries: 2, retryBaseMs: 10 }),
      );
      expect(result).toMatchObject({ object: 'list', data: [{ b64_json: 'QUJD' }] });
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('503（含 task_interrupted 文本）按网关错误退避重试', async () => {
    const server = await startMockServer();
    try {
      server.setHandler((req, res) => {
        if (server.requests.length === 1) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('task_interrupted: generation deadline exceeded');
          return;
        }
        okSse()(req, res, '');
      });
      const result = await callUpstream(
        { prompt: 'x' },
        '/images/generations',
        options(server, { maxRetries: 2, retryBaseMs: 10 }),
      );
      expect(result).toMatchObject({ object: 'list', data: [{ b64_json: 'QUJD' }] });
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('524 按网关错误退避重试', async () => {
    const server = await startMockServer();
    try {
      server.setHandler((req, res) => {
        if (server.requests.length === 1) {
          res.writeHead(524, { 'Content-Type': 'text/html' });
          res.end('<html><head><title>524: A timeout occurred</title></head></html>');
          return;
        }
        okSse()(req, res, '');
      });
      const result = await callUpstream(
        { prompt: 'x' },
        '/images/generations',
        options(server, { maxRetries: 2, retryBaseMs: 10 }),
      );
      expect(result).toMatchObject({ object: 'list', data: [{ b64_json: 'QUJD' }] });
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });
});

describe('callUpstream 错误映射与字段保留', () => {
  it('SSE 信封帧保留 revised_prompt', async () => {
    const server = await startMockServer();
    try {
      server.setHandler(okSse([{ b64_json: 'QUJD', revised_prompt: 'rewritten prompt' }]));
      const result = await callUpstream({ prompt: 'x' }, '/images/generations', options(server));
      expect(result).toMatchObject({
        data: [{ b64_json: 'QUJD', revised_prompt: 'rewritten prompt' }],
      });
    } finally {
      await server.close();
    }
  });

  it('HTTP 429 命中配额标记时给出中文可行动提示且不重试', async () => {
    const server = await startMockServer();
    try {
      server.setHandler((_req, res) => {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'no available image quota',
              type: 'insufficient_quota',
              param: null,
              code: 'insufficient_quota',
            },
          }),
        );
      });
      const error = await callUpstream(
        { prompt: 'x' },
        '/images/generations',
        options(server, { maxRetries: 2, retryBaseMs: 10 }),
      ).then(
        () => null,
        (reason: Error) => reason,
      );
      expect(error).not.toBeNull();
      expect(error!.message).toContain('没有可用图片额度');
      expect(error!.message).toContain('OAuth');
      expect(error!.message).toContain('代理出口地区');
      expect(server.requests).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it('其它 429 保持通用错误文案', async () => {
    const server = await startMockServer();
    try {
      server.setHandler((_req, res) => {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'too many requests' } }));
      });
      const error = await callUpstream(
        { prompt: 'x' },
        '/images/generations',
        options(server),
      ).then(
        () => null,
        (reason: Error) => reason,
      );
      expect(error!.message).toBe('HTTP 429：too many requests');
      expect(error!.message).not.toContain('没有可用图片额度');
    } finally {
      await server.close();
    }
  });

  it('非 429 即使文本命中配额标记也保持通用路径', async () => {
    const server = await startMockServer();
    try {
      server.setHandler((_req, res) => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'insufficient_quota' } }));
      });
      const error = await callUpstream(
        { prompt: 'x' },
        '/images/generations',
        options(server),
      ).then(
        () => null,
        (reason: Error) => reason,
      );
      expect(error!.message).toContain('HTTP 502：insufficient_quota');
      expect(error!.message).not.toContain('没有可用图片额度');
    } finally {
      await server.close();
    }
  });
});
