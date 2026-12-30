// dsh-chatgpt2api-imagegen 插件入口。
//
// 职责：
// - 导出 apply(ctx, config) 注册工具
// - 管理生命周期（ctx.effect）
// - 通过凭据服务解析 API Key（不是 process.env —— 宿主进程里没有 MCP 时代的 env 块）
//
// 这是唯一接触 Cordis 的文件。

import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-tools';
import type { JobRegistry } from '@deepseek-ai/dsh-jobs';
import { readFileSync } from 'node:fs';
import {
  credentialRef,
  isCredentialRefName,
  type CredentialRef,
} from '@deepseek-ai/dsh-credentials';
import z from '@deepseek-ai/schemastery';
import { dshPath } from '@deepseek-ai/dsh-home-paths';

import { createImagesTool } from './tools/create-images.js';
import { infoTool } from './tools/info.js';
import type { ToolDeps } from './tools/deps.js';
import { createState, type State } from './state.js';

export const name = 'imagegen';

export const inject = ['tools'];

/**
 * 插件自己的版本号，唯一来源是 package.json。
 *
 * 用相对当前模块解析而不是 process.cwd()：宿主从任意目录启动都成立。
 * 读不到时回退成 'unknown'，不抛 —— 版本号缺失不该让插件装不上。
 */
function readVersion(): string {
  try {
    const here = new URL('../package.json', import.meta.url);
    const parsed = JSON.parse(readFileSync(here, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version ? parsed.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** 读取一次，整个插件生命周期共用。 */
const VERSION = readVersion();

export interface Config {
  apiKeyRef?: string;
  baseUrl?: string;
  outputRoot?: string;
  maxGlobalConcurrency?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  maxReferenceBytes?: number;
  maxRequestBytes?: number;
}

export const Config = z.object({
  // 凭据名，不是密钥本身。值从凭据库读，环境变量只是回落。
  apiKeyRef: z.string().default('CHATGPT2API_API_KEY'),
  baseUrl: z.string().default('http://127.0.0.1:3000/v1'),
  outputRoot: z.string().default(dshPath('data', 'imagegen', 'output')),
  maxGlobalConcurrency: z.number().step(1).min(1).default(4),
  timeoutMs: z.number().step(1).min(1_000).default(600_000),
  maxRetries: z.number().step(1).min(0).default(2),
  retryBaseMs: z.number().step(1).min(0).default(5_000),
  maxReferenceBytes: z
    .number()
    .step(1)
    .min(1)
    .default(30 * 1024 * 1024),
  maxRequestBytes: z
    .number()
    .step(1)
    .min(1)
    .default(48 * 1024 * 1024),
});

/** 凭据服务在本模块用到的最小面。 */
interface CredentialsFace {
  resolve(ref: CredentialRef): Promise<{ value: string } | undefined>;
}

export function apply(ctx: Context, config: Config): void {
  /**
   * 凭据服务面。由 ctx.inject 就绪后写入，缺席时保持 undefined。
   *
   * 不能用 ctx.get('credentials') —— 跨挂载位置并不可靠
   * （dsh-zhihu-search 实测：同一上下文里 ctx.tools 正常而 ctx.get('credentials') 拿不到）。
   */
  let credentialFace: CredentialsFace | undefined;

  /**
   * 把引用名收窄成 seam 认得的 CredentialRef；语法之外的名字返回 undefined。
   *
   * 引用名在配置里是自由文本，而 seam 的语法是 POSIX shell 标识符。
   * 一个 typo 不该在请求路径上炸开 —— 按「未配置」处理才是对的。
   */
  const brand = (reference: string): CredentialRef | undefined =>
    isCredentialRefName(reference) ? credentialRef(reference) : undefined;

  /**
   * 解析本次调用要用的 API Key。
   *
   * 顺序：凭据域 → 进程环境。后者是回落，因为宿主进程里没有 MCP 时代的 env 块。
   * 每次调用重新解析，不缓存 —— 改凭据不需要重启。
   */
  const resolveApiKey = async (): Promise<string> => {
    const reference = config.apiKeyRef || 'CHATGPT2API_API_KEY';

    if (credentialFace) {
      const ref = brand(reference);
      if (ref) {
        const resolved = await credentialFace.resolve(ref);
        if (resolved?.value?.trim()) return resolved.value.trim();
      }
    }

    // 回落：进程环境。空白一律算未配置。
    return process.env[reference]?.trim() ?? '';
  };

  /**
   * 可选的宿主服务。ctx.inject 的子 fiber 先 await 一个微任务才跑回调，
   * 那时 ctx.effect 已经同步建好了 deps——所以这里只存值，deps 通过 getter 读。
   */
  let jobService: JobRegistry | undefined;

  // 接入凭据服务。可选依赖：缺席时工具照常注册，调用时返回「未配置」。
  ctx.inject(['credentials'], (credCtx) => {
    credentialFace = credCtx.credentials as unknown as CredentialsFace;
  });

  // 接入后台作业服务。可选依赖：缺 jobs 时 background: true 明确报错，
  // 而不是假装成功。
  ctx.inject(['jobs'], (jobCtx) => {
    jobService = jobCtx.jobs;
  });

  ctx.effect(() => {
    const state: State = createState({
      maxConcurrency: config.maxGlobalConcurrency ?? 4,
    });

    // gate 必须来自 state：它保证「N 个 agent 各调一次」与
    // 「1 个 agent 调一次带 N 组任务」对上游的压力一致。
    //
    const deps: ToolDeps = {
      version: VERSION,
      resolveApiKey,
      apiKeyRef: config.apiKeyRef || 'CHATGPT2API_API_KEY',
      gate: state.gate,
      registerAbort(key, controller) {
        state.abortControllers.set(key, controller);
        return () => {
          state.abortControllers.delete(key);
        };
      },
      // 调用时读：inject 回调晚于本 effect 执行。
      getJobs: () => jobService,
      baseUrl: config.baseUrl ?? 'http://127.0.0.1:3000/v1',
      outputRoot: config.outputRoot ?? dshPath('data', 'imagegen', 'output'),
      maxConcurrency: config.maxGlobalConcurrency ?? 4,
      timeoutMs: config.timeoutMs ?? 600_000,
      maxRetries: config.maxRetries ?? 2,
      retryBaseMs: config.retryBaseMs ?? 5_000,
      maxReferenceBytes: config.maxReferenceBytes ?? 30 * 1024 * 1024,
      maxRequestBytes: config.maxRequestBytes ?? 48 * 1024 * 1024,
    };

    const disposers = [
      ctx.tools.register(createImagesTool(deps)),
      ctx.tools.register(infoTool(deps)),
    ];

    return () => {
      for (const dispose of disposers.reverse()) {
        dispose();
      }
      state.dispose();
    };
  }, 'imagegen: tool registration');
}
