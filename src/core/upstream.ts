// chatgpt2api 客户端：固定走 SSE 解析图片帧。
//
// 必须流式：上游先发 heartbeat 注释帧保活再出图。经 Cloudflare 免费版那种
// 源站 100 秒超时的反向代理时，非流式要等整张图生成完才回响应头，一超 100 秒必被掐成 524。

export interface CallUpstreamOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  retryBaseMs: number;
}

/**
 * 把一帧 SSE 解析成对象。
 * 帧格式：event: <type>\ndata: {...}\n\n，冒号开头的注释帧（: heartbeat）直接忽略。
 */
function parseFrame(frame: string): { event: string; value: unknown } | null {
  let event = 'message';
  const data: string[] = [];

  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trim());
  }

  if (data.length === 0) return null;

  const raw = data.join('\n');
  if (raw === '[DONE]') return null;

  try {
    return { event, value: JSON.parse(raw) };
  } catch {
    return null;
  }
}

/** 判断任意值是不是非 null 的普通对象（非数组），用于安全取值前收窄。 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** 从已收窄的对象里提取 b64_json / url 字符串字段，兼容 exactOptionalPropertyTypes。 */
const pickImage = (obj: Record<string, unknown>): { b64_json?: string; url?: string } => {
  const result: { b64_json?: string; url?: string } = {};
  if (typeof obj.b64_json === 'string') result.b64_json = obj.b64_json;
  if (typeof obj.url === 'string') result.url = obj.url;
  return result;
};

/** 解析 SSE 流，收集所有带 b64_json 或 url 的帧。 */
async function readImageSse(response: Response): Promise<{
  object: string;
  created?: number;
  data: Array<{ b64_json?: string; url?: string }>;
  usage?: unknown;
}> {
  const items: Array<{ b64_json?: string; url?: string }> = [];
  let usage: unknown = null;
  let created: number | null = null;
  let failure = '';

  const accept = (frame: string) => {
    const parsed = parseFrame(frame);
    if (!parsed) return;

    const { event, value } = parsed;

    const errorMessage = (() => {
      if (!isRecord(value)) return '';
      if (event === 'error' || value.type === 'error' || value.error) {
        const err = isRecord(value.error) ? value.error : undefined;
        return String(err?.message ?? value.message ?? '');
      }
      if (typeof value.type === 'string' && value.type.endsWith('.failed')) {
        const err = isRecord(value.error) ? value.error : undefined;
        return String(err?.message ?? value.message ?? '');
      }
      return '';
    })();

    if (errorMessage) {
      failure = errorMessage.slice(0, 600);
      return;
    }

    if (!isRecord(value)) return;
    if (typeof value.created === 'number') created = value.created;
    if (value.usage) usage = value.usage;

    // 只认信封帧（chatgpt2api ≥ 2.1）：
    //   {object:"image.generation.result", data:[{b64_json}, …]}
    // 旧版逐帧形态（≤ 2.0）已不再支持。
    if (Array.isArray(value.data)) {
      for (const item of value.data) {
        if (isRecord(item) && (typeof item.b64_json === 'string' || typeof item.url === 'string')) {
          items.push(pickImage(item));
        }
      }
      return;
    }

    if (typeof value.b64_json === 'string' || typeof value.url === 'string') {
      items.push(pickImage(value));
    }
  };

  const decoder = new TextDecoder();
  let buffer = '';

  // 统一换行：有些代理或服务端会发 CRLF，按 \n\n 切帧会完全切不开。
  const normalize = (text: string) => text.replaceAll('\r\n', '\n');

  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    buffer = normalize(buffer + decoder.decode(chunk, { stream: true }));

    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      accept(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
    }
  }

  buffer = normalize(buffer + decoder.decode());
  if (buffer.trim()) accept(buffer);

  if (items.length === 0) {
    throw new Error(
      failure
        ? `上游流里没有图片数据：${failure}`
        : '上游流里没有图片数据（流被关闭但没有 completed 帧）',
    );
  }

  return {
    object: 'list',
    ...(created !== null ? { created } : {}),
    data: items,
    ...(usage !== null ? { usage } : {}),
  };
}

/** 网关类错误码，属瞬时过载，可重试。 */
const RETRYABLE = new Set([502, 503, 504, 524]);

/**
 * 服务端 deadline 判定。
 *
 * 503 有两种来源：网关瞬时过载，和服务端判定「这次生成超过截止线」。
 * 后者带 task_interrupted，同一份请求再发一次只会再撞同一条线：
 * 图生图单张 2 到 6 分钟，重试两次能把一次调用拖到 30 分钟以上，
 * 而 MCP 客户端通常 10 分钟就先超时了。这种 503 必须直接失败。
 */
const DEADLINE_MARK = /task_interrupted/i;

/**
 * 把上游错误响应压成一行可读原因。
 * 网关会返回整页 HTML，直接塞进返回会把表格撑爆，也没人看得懂。
 */
export function describeHttpError(status: number, body: string): string {
  const text = String(body ?? '');

  // Cloudflare 的 5xx 页面里 <title> 就是人话原因。
  const title = text.match(/<title>([^<]{1,120})<\/title>/i)?.[1];
  if (title) return `HTTP ${status}：${title.replace(/\s+/g, ' ').trim()}`;

  // 上游自己的 JSON 错误。
  try {
    const parsed = JSON.parse(text);
    const message = parsed?.error?.message ?? parsed?.message;
    if (message) return `HTTP ${status}：${String(message).slice(0, 160)}`;
  } catch {
    // 不是 JSON，继续按纯文本处理
  }

  const plain = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return plain ? `HTTP ${status}：${plain.slice(0, 160)}` : `HTTP ${status}`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 带上游 HTTP 状态码与重试标记的错误。 */
interface UpstreamHttpError extends Error {
  status: number;
  retryable: boolean;
}

/** 构造一个带 status 与 retryable 的自定义错误。 */
const makeUpstreamError = (
  message: string,
  status: number,
  retryable: boolean,
): UpstreamHttpError => Object.assign(new Error(message), { status, retryable });

/**
 * 调一次 chatgpt2api，网关类错误自动重试。
 * 支持外部 AbortSignal，用 AbortSignal.any 合并内部超时。
 */
export async function callUpstream(
  payload: Record<string, unknown>,
  path: string,
  options: CallUpstreamOptions,
  externalSignal?: AbortSignal,
): Promise<unknown> {
  if (!options.apiKey) {
    throw new Error(
      '缺少 API Key。请在插件配置里设置 apiKeyRef，或设置环境变量 CHATGPT2API_API_KEY。',
    );
  }

  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    if (attempt > 0) await sleep(options.retryBaseMs * attempt);
    try {
      return await callOnce(payload, path, options, externalSignal);
    } catch (error) {
      lastError = error as Error;
      if (!isRecord(error) || error.retryable !== true) throw error;
    }
  }

  throw new Error(
    `${lastError?.message ?? '未知错误'}（已重试 ${options.maxRetries} 次仍失败，多为上游瞬时过载，稍后再试或降低并发）`,
    {
      cause: lastError,
    },
  );
}

async function callOnce(
  payload: Record<string, unknown>,
  path: string,
  options: CallUpstreamOptions,
  externalSignal?: AbortSignal,
): Promise<unknown> {
  // 用 AbortSignal.any 合并外部取消与内部超时
  const signals = [AbortSignal.timeout(options.timeoutMs)];
  if (externalSignal) signals.push(externalSignal);
  const combinedSignal = AbortSignal.any(signals);

  try {
    const response = await fetch(`${options.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({ ...payload, stream: true }),
      signal: combinedSignal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const error = makeUpstreamError(
        describeHttpError(response.status, body),
        response.status,
        RETRYABLE.has(response.status) && !DEADLINE_MARK.test(body),
      );
      throw error;
    }

    // 前置代理把响应体缓冲成 JSON 时的兜底。
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('event-stream')) {
      const body = await response.text();
      try {
        return JSON.parse(body);
      } catch {
        throw new Error(`上游返回非 JSON：${body.slice(0, 300)}`);
      }
    }

    return await readImageSse(response);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      if (externalSignal?.aborted) {
        throw new Error('cancelled', { cause: error });
      }
      throw new Error(
        `上游超时（${Math.round(options.timeoutMs / 1000)}s）。图生图单张 2 到 6 分钟属正常，慢不等于卡死。`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** 探测上游可用模型。不可达返回 null，不抛错。 */
export async function probeModels(baseUrl: string, apiKey?: string): Promise<string[] | null> {
  try {
    const response = await fetch(`${baseUrl}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;

    const body = (await response.json()) as { data?: Array<{ id?: string }> };
    return (body?.data ?? []).map(({ id }) => id).filter((id): id is string => Boolean(id));
  } catch {
    return null;
  }
}
