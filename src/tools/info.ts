// imagegen_info 工具：查询参数、输出位置、展示规范与当前配置。
//
// 职责：
// - 返回参数速查、输出位置规则、Markdown 排版规范与当前配置
// - 不确定参数怎么传、图片要放哪、多张图怎么排才不被渲染破坏，先调这个
// - 返回纯文本，不是 JSON

import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ToolDeps } from './deps.js';
import { PARAMS, OUTPUT, DISPLAY_RULES, DISPLAY_TEMPLATES, EXAMPLES } from './format-info.js';
import {
  IMAGE_MODELS,
  RATIOS,
  RESOLUTIONS,
  IMAGE_SIZES,
  UPSTREAM,
  DEFAULT_MODEL,
  DEFAULT_CONCURRENCY,
  MAX_JOBS,
  MAX_CONCURRENCY,
} from '../core/config.js';

export interface InfoOutput {
  /** 插件自身版本，来自 package.json，不是上游服务的版本。 */
  version: string;
  upstream: string;
  backend: string;
  models: string[];
  defaults: {
    model: string;
    output: string;
    concurrency: number;
    timeoutMs: number;
  };
  limits: {
    maxJobs: number;
    maxConcurrency: number;
    maxGlobalConcurrency: number;
    maxRetries: number;
    maxReferenceBytes: number;
    maxRequestBytes: number;
  };
  ratios: string[];
  resolutions: string[];
  sizes: string[];
  paramTips: string[];
  outputTips: string[];
  displayRules: string[];
  displayTemplates: string[];
  examples: string[];
}

export function infoTool(deps: ToolDeps): ToolDefinition {
  return defineTool({
    name: 'imagegen_info',
    description: `返回参数速查、输出位置规则、Markdown 排版规范与当前配置。
不确定参数怎么传、图片要放哪、多张图怎么排才不被渲染破坏，先调这个。
返回纯文本，不是 JSON。`,

    parameters: {},

    output: {
      // 结构化输出用 `json` 叶子：嵌套 object 要逐层写 additionalProperties，
      // 收益不抵成本。模型读到的是 render 产出的文本。
      schema: { type: 'json' } as const,
      render: (_args: unknown, raw: unknown) => {
        const value = raw as InfoOutput;
        const lines: string[] = [];

        lines.push('== 上游状态 ==');
        lines.push(`imagegen ${value.version}`);
        lines.push(`upstream  ${value.upstream}`);
        lines.push(`backend   ${value.backend}`);
        lines.push(`models    ${value.models.join('  ')}`);
        lines.push('');

        lines.push('== 默认配置 ==');
        lines.push(`model       ${value.defaults.model}`);
        // 路径统一转正斜杠：反斜杠在 Markdown 里是转义符，复制出去也容易出错。
        lines.push(`output      ${value.defaults.output.replaceAll('\\', '/')}`);
        lines.push(`concurrency ${value.defaults.concurrency}`);
        lines.push(`timeoutMs   ${value.defaults.timeoutMs}`);
        lines.push('');

        lines.push('== 上限 ==');
        lines.push(`maxJobs             ${value.limits.maxJobs}`);
        lines.push(`maxConcurrency      ${value.limits.maxConcurrency}`);
        lines.push(`maxGlobalConcurrency ${value.limits.maxGlobalConcurrency}`);
        lines.push(`maxRetries          ${value.limits.maxRetries}`);
        lines.push(`maxReferenceBytes   ${value.limits.maxReferenceBytes}`);
        lines.push(
          `maxRequestBytes     ${value.limits.maxRequestBytes}  (默认 48MiB，低于上游 50MB 请求体硬限)`,
        );
        lines.push('');

        lines.push('== 比例 ==');
        lines.push(value.ratios.join('  '));
        lines.push('');

        lines.push('== 分辨率 ==');
        lines.push(value.resolutions.join('  '));
        lines.push('');

        lines.push('== 尺寸 ==');
        lines.push(value.sizes.join('  '));
        lines.push('');

        lines.push('== 参数速查 ==');
        for (const tip of value.paramTips) {
          lines.push(tip);
        }
        lines.push('');

        lines.push('== 输出位置 ==');
        for (const tip of value.outputTips) {
          lines.push(tip);
        }
        lines.push('');

        lines.push('== 展示规范 ==');
        for (const rule of value.displayRules) {
          lines.push(rule);
        }
        lines.push('');

        lines.push('== 排版模板 ==');
        for (const template of value.displayTemplates) {
          lines.push(template);
        }
        lines.push('');

        lines.push('== 调用示例 ==');
        for (const example of value.examples) {
          lines.push(example);
        }

        return [{ type: 'text', text: lines.join('\n') }];
      },
    },

    async execute(_args: unknown, _exec) {
      // 这些值必须来自真实来源：用户改了配置，info 报的数字就得跟着变，
      // 否则模型会按假数字做决策。
      return {
        version: deps.version,
        upstream: deps.baseUrl,
        backend: `${UPSTREAM.name} ${UPSTREAM.baseline}`,
        models: IMAGE_MODELS,
        defaults: {
          model: DEFAULT_MODEL,
          output: deps.outputRoot,
          concurrency: DEFAULT_CONCURRENCY,
          timeoutMs: deps.timeoutMs,
        },
        limits: {
          maxJobs: MAX_JOBS,
          maxConcurrency: MAX_CONCURRENCY,
          maxGlobalConcurrency: deps.maxConcurrency,
          maxRetries: deps.maxRetries,
          maxReferenceBytes: deps.maxReferenceBytes,
          maxRequestBytes: deps.maxRequestBytes,
        },
        ratios: RATIOS,
        resolutions: RESOLUTIONS,
        sizes: IMAGE_SIZES,
        paramTips: PARAMS,
        outputTips: OUTPUT,
        displayRules: DISPLAY_RULES,
        displayTemplates: DISPLAY_TEMPLATES,
        examples: EXAMPLES,
      };
    },
  });
}
