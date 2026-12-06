// imagegen_info 工具：查询参数、输出位置、展示规范与当前配置。
//
// 职责：
// - 返回参数速查、输出位置规则、Markdown 排版规范与当前配置
// - 不确定参数怎么传、图片要放哪、多张图怎么排才不被渲染破坏，先调这个
// - 返回纯文本，不是 JSON

import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ToolDeps } from './deps.js';
import { IMAGE_MODELS, RATIOS, RESOLUTIONS, IMAGE_SIZES, UPSTREAM } from '../core/config.js';

export interface InfoOutput {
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
        lines.push(`output      ${value.defaults.output}`);
        lines.push(`concurrency ${value.defaults.concurrency}`);
        lines.push(`timeoutMs   ${value.defaults.timeoutMs}`);
        lines.push('');

        lines.push('== 上限 ==');
        lines.push(`maxJobs             ${value.limits.maxJobs}`);
        lines.push(`maxConcurrency      ${value.limits.maxConcurrency}`);
        lines.push(`maxGlobalConcurrency ${value.limits.maxGlobalConcurrency}`);
        lines.push(`maxRetries          ${value.limits.maxRetries}`);
        lines.push(`maxReferenceBytes   ${value.limits.maxReferenceBytes}`);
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
      return {
        version: '0.14.0',
        upstream: deps.baseUrl,
        backend: `${UPSTREAM.name} ${UPSTREAM.baseline}`,
        models: IMAGE_MODELS,
        defaults: {
          model: 'auto',
          output: deps.outputRoot,
          concurrency: 3,
          timeoutMs: deps.timeoutMs,
        },
        limits: {
          maxJobs: 8,
          maxConcurrency: 6,
          maxGlobalConcurrency: 4,
          maxRetries: 2,
          maxReferenceBytes: deps.maxReferenceBytes,
        },
        ratios: RATIOS,
        resolutions: RESOLUTIONS,
        sizes: IMAGE_SIZES,
        paramTips: [
          '批量      jobs: [{prompt}, {prompt}]  一次调用跑多组，自动并发',
          '单任务    {prompt: "…"}  只有一个任务时不用包数组',
          '图生图    jobs: [{prompt, images: ["path1", "path2"]}]  最多 2 张参考图',
          '比例      ratio: "16:9"  横竖版用它，不要用 size',
          '分辨率    resolution: "2k"  只对方形生效',
          '尺寸      size: "1024x1024"  只有用户点名像素时用，非方形会变形',
          '动画      animated: true  帧数写进 prompt，尺寸由上游决定',
          '模型      model: "auto"  默认 auto，服务端自行决定',
          '并发      concurrency: 3  1-6，默认 3',
          '后台      background: true  任务多或耗时长时置 true',
        ],
        outputTips: [
          '一条规则  带图片扩展名才是给它命名，不带就是文件夹',
          '省略      默认输出根，自动命名',
          '目录      "兔子/"  末尾斜杠显式指定目录',
          '文件      "兔子/三视图.png"  带扩展名指定文件',
          '相对路径  按输出根解析，不许爬出',
          '绝对路径  直接用',
          '重名      自动加 -2、-3，绝不覆盖',
          '扩展名    只用来判断文件还是文件夹，真实格式由字节魔数决定',
          '中文路径  支持，但 Markdown 引用要包尖括号',
          '空格路径  支持，但 Markdown 引用要包尖括号',
          '特殊字符  路径里不要有 #、?、% 等 URL 特殊字符',
        ],
        displayRules: [
          '图片独立成段    前后各留一个空行，否则会被并进文字段落或标题',
          '一格只放一个元素  要么一张图，要么一段文字；单元格内不能换行，HTML 标签不解析',
          '图文相邻不用表格  改用普通段落：文字、空行、图片、空行',
          '表格只有两种    纯文字表，或「文字列 + 图列」的组合网格',
          '图宽等于列宽    图列越多每张越小；只有一列图列时最大',
          '说明写进表头    单元格放不下说明时，表头行是该列唯一能写字的位置',
          '只用纯 Markdown  不用任何 HTML 标签',
          '路径用正斜杠 /  反斜杠在 Markdown 里是转义符',
          '感叹号决定形式  ![](...) 直接出图，[](...) 只出可点文字',
          '方括号不是图注  [] 里是 alt，图加载失败才显示，要配文就另起一段',
        ],
        displayTemplates: [
          'T1 图文流    图最大、每张带文字时用，不用表格',
          'T2 文字加图列  文字与图并排、图仍要大',
          'T3 一行多图    一行文字对多张图',
          'T4 多图网格    多图同屏对比，文字放表头',
          'T5 图加纯文字表  既要看细节又要清单，图逐张铺开、表格只放文字',
        ],
        examples: [
          '一张图      {"prompt": "白底三视图，橘黄色兔子"}',
          '两张图      {"jobs": [{"prompt": "正面"}, {"prompt": "侧面"}]}',
          '图生图      {"prompt": "背景换成雪山", "images": ["D:/photos/input.png"]}',
          '批量        {"jobs": [{"prompt": "猫"}, {"prompt": "狗"}, {"prompt": "鸟"}], "concurrency": 3}',
          '指定比例    {"prompt": "风景", "ratio": "16:9"}',
          '指定分辨率  {"prompt": "头像", "resolution": "2k"}',
          '动画        {"prompt": "10 帧，无缝循环", "animated": true}',
          '后台作业    {"jobs": [...], "background": true}',
          '指定输出    {"prompt": "测试", "output": "D:/images/test.png"}',
        ],
      };
    },
  });
}
