import { describe, it, expect } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { JobHandle, JobSpec } from '@deepseek-ai/dsh-jobs';
import http from 'node:http';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as imagegen from '../src/index.js';
import type { CreateImagesOutput } from '../src/tools/create-images.js';
import type { InfoOutput } from '../src/tools/info.js';

interface HostOptions {
  jobs?: boolean;
  credentials?: { value: string } | null;
  config?: Record<string, unknown>;
}

async function createHost(options: HostOptions = {}) {
  const ctx = new Context();
  const tools = new Map<string, ToolDefinition>();
  ctx.provide('tools' as string, {
    register(tool: ToolDefinition) {
      tools.set(tool.name, tool);
      return () => {
        tools.delete(tool.name);
      };
    },
  });
  const started: JobSpec[] = [];
  if (options.jobs === true) {
    ctx.provide('jobs' as string, {
      start(spec: JobSpec) {
        started.push(spec);
        return 'image-job-test-0001';
      },
    });
  }
  if (options.credentials) {
    const credential = options.credentials;
    ctx.provide('credentials' as string, {
      async resolve() {
        return { value: credential.value, source: 'test' };
      },
    });
  }
  const fiber = ctx.plugin(imagegen, options.config ?? {});
  await fiber;
  // ctx.inject 的子 fiber 先 await 一个微任务才跑回调；等它把任务/凭据服务写进来。
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { ctx, tools, started, fiber };
}

type Host = Awaited<ReturnType<typeof createHost>>;

async function disposeHost(host: Host): Promise<void> {
  await (host.fiber as unknown as { dispose(): Promise<void> | void }).dispose();
}

function createExec(): ToolRunContext {
  return {
    callId: 'call-1',
    rootCallId: 'call-1',
    name: 'imagegen_create',
    signal: new AbortController().signal,
    agent: { id: 'session-test' },
  } as unknown as ToolRunContext;
}

/** 最小合法 PNG 头，够 extFromBuffer 与 imageSize 识别。 */
function pngBase64(width: number, height: number): string {
  const buffer = Buffer.alloc(33);
  buffer[0] = 0x89;
  buffer.write('PNG', 1, 'latin1');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer.toString('base64');
}

const PNG_B64 = pngBase64(64, 64);

interface MockServer {
  url: string;
  close(): Promise<void>;
}

async function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('mock server 没有拿到端口');
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  } satisfies MockServer;
}

const ssePng =
  (
    requests?: Array<{ authorization?: string; body: string }>,
  ): ((req: http.IncomingMessage, res: http.ServerResponse) => void) =>
  (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => {
      requests?.push({
        ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
        body,
      });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': stream-open\n\n');
      res.write(
        `data: ${JSON.stringify({ object: 'image.generation.result', created: 1, data: [{ b64_json: PNG_B64 }] })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
    });
  };

describe('imagegen_create 接线（真实 Cordis）', () => {
  it('提供 jobs 时 background:true 调用 jobs.start 并返回 jobId', async () => {
    const host = await createHost({ jobs: true, credentials: { value: 'test-key' } });
    try {
      const tool = host.tools.get('imagegen_create');
      expect(tool).toBeDefined();
      const out = (await tool!.execute(
        { jobs: [{ prompt: 'a cat' }], background: true },
        createExec(),
      )) as CreateImagesOutput;

      expect(host.started).toHaveLength(1);
      const spec = host.started[0]!;
      expect(spec.kind).toBe('image');
      expect(spec.label).toContain('1 组任务');
      expect(spec.owner).toBe('session-test');
      expect(spec.toolCall).toEqual({ callId: 'call-1', rootCallId: 'call-1' });
      expect(spec.outputLimitBytes).toBe(32 * 1024);
      expect(out.jobId).toBe('image-job-test-0001');
      expect(out.verdict).toContain('image-job-test-0001');
      expect(out.results).toEqual([]);
    } finally {
      await disposeHost(host);
    }
  });

  it('缺 jobs 时 background:true 明确拒绝且不返回 jobId', async () => {
    const host = await createHost({ credentials: { value: 'test-key' } });
    try {
      const out = (await host.tools
        .get('imagegen_create')!
        .execute(
          { jobs: [{ prompt: 'a cat' }], background: true },
          createExec(),
        )) as CreateImagesOutput;

      expect(out.verdict).toContain('宿主没有挂载 jobs 服务');
      expect(out.jobId).toBeUndefined();
      expect(out.results).toEqual([]);
    } finally {
      await disposeHost(host);
    }
  });

  it('缺 Key 文案使用配置的 apiKeyRef 名', async () => {
    const previous = process.env.MY_IMAGE_KEY;
    delete process.env.MY_IMAGE_KEY;
    const host = await createHost({ config: { apiKeyRef: 'MY_IMAGE_KEY' } });
    try {
      const out = (await host.tools
        .get('imagegen_create')!
        .execute({ jobs: [{ prompt: 'a cat' }] }, createExec())) as CreateImagesOutput;
      expect(out.verdict).toContain('MY_IMAGE_KEY');
      expect(out.verdict).not.toContain('CHATGPT2API_API_KEY');
    } finally {
      await disposeHost(host);
      if (previous !== undefined) process.env.MY_IMAGE_KEY = previous;
    }
  });

  it('凭据值两端空白被 trim 后才进 Authorization 头', async () => {
    const requests: Array<{ authorization?: string; body: string }> = [];
    const server = await startServer(ssePng(requests));
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-wiring-'));
    const host = await createHost({
      credentials: { value: '  \u00A0test-key\u00A0  ' },
      config: { baseUrl: server.url, outputRoot: dir, maxRetries: 0, timeoutMs: 3_000 },
    });
    try {
      const out = (await host.tools
        .get('imagegen_create')!
        .execute({ jobs: [{ prompt: 'a cat' }] }, createExec())) as CreateImagesOutput;

      expect(out.verdict).toContain('1/1 ok');
      expect(requests).toHaveLength(1);
      expect(requests[0]!.authorization).toBe('Bearer test-key');
      expect(JSON.parse(requests[0]!.body)).toMatchObject({
        model: 'auto',
        prompt: 'a cat',
        stream: true,
      });
    } finally {
      await disposeHost(host);
      await rm(dir, { recursive: true, force: true });
      await server.close();
    }
  });

  it('run(): 落盘后 job.append 与 updateProgress 收到增量行', async () => {
    const server = await startServer(ssePng());
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-wiring-'));
    const host = await createHost({
      jobs: true,
      credentials: { value: 'test-key' },
      config: { baseUrl: server.url, outputRoot: dir, maxRetries: 0, timeoutMs: 3_000 },
    });
    try {
      await host.tools
        .get('imagegen_create')!
        .execute({ jobs: [{ prompt: 'a cat' }], background: true }, createExec());
      const spec = host.started[0]!;
      const appended: string[] = [];
      const progress: string[] = [];
      const handle = {
        id: 'image-job-test-0001',
        append(text: string) {
          appended.push(text);
        },
        updateProgress(line: string) {
          progress.push(line);
        },
      } as unknown as JobHandle;

      const hooks = spec.run(handle);
      const outcome = await hooks.done;

      expect(outcome.status).toBe('completed');
      expect(outcome.detail).toBe('1/1 ok');
      expect(outcome.result).toContain('markdown:');
      expect(appended).toHaveLength(1);
      expect(appended[0]).toContain('![img](<');
      expect(appended[0]).toContain('#1-1');
      expect(progress).toEqual([expect.stringContaining('#1-1')]);
      expect(await readdir(dir)).toHaveLength(1);
    } finally {
      await disposeHost(host);
      await rm(dir, { recursive: true, force: true });
      await server.close();
    }
  });

  it('run(): cancel 后 done 收敛为 killed', async () => {
    let markSeen: () => void = () => {};
    const seen = new Promise<void>((resolve) => {
      markSeen = resolve;
    });
    const server = await startServer((req, res) => {
      req.resume();
      markSeen();
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': stream-open\n\n');
      // 不结束响应：等 cancel 触发 abort。
    });
    const dir = await mkdtemp(join(tmpdir(), 'imagegen-wiring-'));
    const host = await createHost({
      jobs: true,
      credentials: { value: 'test-key' },
      config: { baseUrl: server.url, outputRoot: dir, maxRetries: 0, timeoutMs: 10_000 },
    });
    try {
      await host.tools
        .get('imagegen_create')!
        .execute({ jobs: [{ prompt: 'a cat' }], background: true }, createExec());
      const spec = host.started[0]!;
      const handle = {
        id: 'image-job-test-0001',
        append() {},
        updateProgress() {},
      } as unknown as JobHandle;

      const hooks = spec.run(handle);
      await seen;
      hooks.cancel('test cancel');
      const outcome = await hooks.done;

      expect(outcome.status).toBe('killed');
      expect(outcome.detail).toContain('cancelled');
    } finally {
      await disposeHost(host);
      await rm(dir, { recursive: true, force: true });
      await server.close();
    }
  });
});

describe('imagegen_info 接线（真实 Cordis）', () => {
  it('limits 含 maxRequestBytes，render 标注默认 48MiB', async () => {
    const host = await createHost({});
    try {
      const tool = host.tools.get('imagegen_info');
      expect(tool).toBeDefined();
      const raw = (await tool!.execute({}, createExec())) as InfoOutput;

      expect(raw.limits.maxRequestBytes).toBe(48 * 1024 * 1024);
      const blocks = tool!.output!.render!({}, raw as never);
      const first = blocks[0]!;
      const text = first.type === 'text' ? first.text : '';
      expect(text).toContain('maxRequestBytes');
      expect(text).toContain('48MiB');
    } finally {
      await disposeHost(host);
    }
  });
});
