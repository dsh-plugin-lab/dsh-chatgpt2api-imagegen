// chatgpt2api 客户端：固定以 stream:true 调用、按 SSE 帧解析图片结果。
//
// 上游 2.2.0 是先等全部图片生成完再 startSSE，一次性写 `image.generation.result`
// 信封帧与 [DONE]（生成期间没有心跳帧；见上游 internal/handler/ai.go:485-508、744-751）。
// 这里保留 stream:true 以拿信封帧；非 SSE 的 200 JSON 响应由 callOnce 兜底解析。

export interface CallUpstreamOptions {
  apiKey: string;
  /** 凭据引用名，仅用于缺 Key 时的提示文案。 */
  apiKeyRef?: string;
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  retryBaseMs: number;
  /** 发往上游的 JSON body 字节上限；未设置时不检查。 */
  maxRequestBytes?: number;
}

/**
 * 把一帧 SSE 解析成对象。
 * 帧格式：event: <type>\ndata: {...}\n\n，冒号开头的注释帧（如 `: stream-open`）直接忽略。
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

/** 上游 data[] 里插件关心的字段。 */
interface ImageItem {
  b64_json?: string;
  url?: string;
  revised_prompt?: string;
}

/** 从已收窄的对象里提取 b64_json / url / revised_prompt 字符串字段，兼容 exactOptionalPropertyTypes。 */
const pickImage = (obj: Record<string, unknown>): ImageItem => {
  const result: ImageItem = {};
  if (typeof obj.b64_json === 'string') result.b64_json = obj.b64_json;
  if (typeof obj.url === 'string') result.url = obj.url;
  if (typeof obj.revised_prompt === 'string') result.revised_prompt = obj.revised_prompt;
  return result;
};

/** 解析 SSE 流，收集所有带 b64_json 或 url 的帧。 */
async function readImageSse(response: Response): Promise<{
  object: string;
  created?: number;
  data: ImageItem[];
  usage?: unknown;
}> {
  const items: ImageItem[] = [];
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

/** 网关类错误码，属瞬时过载，可重试（429 配额耗尽不在此列）。 */
const RETRYABLE = new Set([502, 503, 504, 524]);

/** 上游 429 的额度耗尽标记（service/ai.go:415-416 的 insufficient_quota / no available image quota）。 */
const QUOTA_MARK = /insufficient_quota|no available image quota/i;

/** HTTP 429 且文本命中配额标记时的可行动提示；其它状态/文本返回 null，走通用 describeHttpError。 */
function describeQuotaError(status: number, body: string): string | null {
  if (status !== 429 || !QUOTA_MARK.test(body)) return null;
  return (
    '上游 HTTP 429：chatgpt2api 账号池当前没有可用图片额度（insufficient_quota）。' +
    '请检查上游账号：OAuth / Token 是否需要刷新、剩余图片额度是否耗尽，以及代理出口地区是否可用；' +
    '修复前重试无效。'
  );
}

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

/** 可被外部 signal 打断的退避等待；取消时立刻以 cancelled 结束，不等退避跑完。 */
const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('cancelled'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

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

const fmtRequestBytes = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${bytes} B`;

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
    const reference = options.apiKeyRef || 'CHATGPT2API_API_KEY';
    throw new Error(`缺少 API Key。请在凭据库里配置 ${reference}，或设置同名环境变量。`);
  }

  // body 只序列化一次：大小校验看到的就是真正发出去的字节。
  const body = JSON.stringify({ ...payload, stream: true });
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  if (options.maxRequestBytes !== undefined && bodyBytes > options.maxRequestBytes) {
    throw new Error(
      `请求体 ${fmtRequestBytes(bodyBytes)} 超过上限 ${fmtRequestBytes(options.maxRequestBytes)}` +
        '（maxRequestBytes）。参考图经 base64 后约膨胀 1.33 倍，请减少参考图数量或先压缩图片。',
    );
  }

  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    if (attempt > 0) await sleep(options.retryBaseMs * attempt, externalSignal);
    try {
      return await callOnce(body, path, options, externalSignal);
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
  body: string,
  path: string,
  options: CallUpstreamOptions,
  externalSignal?: AbortSignal,
): Promise<unknown> {
  // 用 AbortSignal.any 合并外部取消与内部超时
  const signals = [AbortSignal.timeout(options.timeoutMs)];
  if (externalSignal) signals.push(externalSignal);
  const combinedSignal = AbortSignal.any(signals);

  try {
    // 尾斜杠会拼出 `//images/...`，Gin 的 POST 不会重定向，直接 404。
    const baseUrl = options.baseUrl.replace(/\/+$/, '');
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body,
      signal: combinedSignal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      const error = makeUpstreamError(
        describeQuotaError(response.status, text) ?? describeHttpError(response.status, text),
        response.status,
        RETRYABLE.has(response.status),
      );
      throw error;
    }

    // 前置代理把响应体缓冲成 JSON 时的兜底。
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('event-stream')) {
      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`上游返回非 JSON：${text.slice(0, 300)}`);
      }
    }

    return await readImageSse(response);
  } catch (error) {
    // 外部取消优先：不论 fetch 抛的是 AbortError、TimeoutError 还是 signal.reason 原值。
    if (externalSignal?.aborted) {
      throw new Error('cancelled', { cause: error });
    }
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new Error(
        `上游超时（${Math.round(options.timeoutMs / 1000)}s）。图生图单张 2 到 6 分钟属正常，慢不等于卡死。`,
        { cause: error },
      );
    }
    throw error;
  }
}
