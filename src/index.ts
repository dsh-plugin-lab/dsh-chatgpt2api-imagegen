// dsh-imagegen 插件入口。
//
// 职责：
// - 导出 apply(ctx, config) 注册工具
// - 管理生命周期（ctx.effect）
// - 注入依赖（tools、attachments）
//
// 这是唯一接触 Cordis 的文件。

import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-attachment';
import z from '@deepseek-ai/schemastery';
import { dshPath } from '@deepseek-ai/dsh-home-paths';

import { createImagesTool } from './tools/create-images.js';
import { infoTool } from './tools/info.js';
import type { ToolDeps } from './tools/deps.js';

export const name = 'imagegen';

export const inject = ['tools'];

export interface Config {
  apiKeyRef?: string;
  baseUrl?: string;
  outputRoot?: string;
  maxGlobalConcurrency?: number;
  defaultModel?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  maxReferenceBytes?: number;
}

export const Config = z.object({
  apiKeyRef: z.string().default('CHATGPT2API_API_KEY'),
  baseUrl: z.string().default('http://127.0.0.1:3000/v1'),
  outputRoot: z.string().default(dshPath('data', 'imagegen', 'output')),
  maxGlobalConcurrency: z.number().default(4),
  defaultModel: z.string().default('auto'),
  timeoutMs: z.number().default(600_000),
  maxRetries: z.number().default(2),
  retryBaseMs: z.number().default(5_000),
  maxReferenceBytes: z.number().default(30 * 1024 * 1024),
});

export function apply(ctx: Context, config: Config): void {
  // 构造工具依赖
  const deps: ToolDeps = {
    apiKey: process.env[config.apiKeyRef ?? 'CHATGPT2API_API_KEY'] ?? '',
    baseUrl: config.baseUrl ?? 'http://127.0.0.1:3000/v1',
    outputRoot: config.outputRoot ?? dshPath('data', 'imagegen', 'output'),
    maxConcurrency: config.maxGlobalConcurrency ?? 4,
    timeoutMs: config.timeoutMs ?? 600_000,
    maxRetries: config.maxRetries ?? 2,
    retryBaseMs: config.retryBaseMs ?? 5_000,
    maxReferenceBytes: config.maxReferenceBytes ?? 30 * 1024 * 1024,
  };

  // 注册工具
  ctx.effect(() => {
    const disposers = [
      ctx.tools.register(createImagesTool(deps)),
      ctx.tools.register(infoTool(deps)),
    ];

    return () => {
      for (const dispose of disposers.reverse()) {
        dispose();
      }
    };
  }, 'imagegen: tool registration');
}
