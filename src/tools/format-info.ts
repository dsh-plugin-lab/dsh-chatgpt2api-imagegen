// 排版知识与渲染工具。纯函数，只依赖 core/config 的常量。
// 被 info.ts 消费，组装 imagegen_info 的输出。

import { MAX_IMAGES } from '../core/config.js';

/**
 * 中文是双宽字符，按字符数补空格会把列撑歪。按显示宽度补齐。
 * 列表统一用 [标签, 说明] 或 [标签, [多行]] 的形式，由 columns 渲染。
 */
export const displayWidth = (text: string): number =>
  [...text].reduce(
    (sum, char) =>
      sum +
      (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60]/.test(char)
        ? 2
        : 1),
    0,
  );

export function columns(rows: Array<[string, string | string[]]>): string[] {
  const width = Math.max(...rows.map(([label]) => displayWidth(label)));

  return rows.flatMap(([label, rest]) => {
    const pad = ' '.repeat(width - displayWidth(label) + 2);
    const [first, ...more] = Array.isArray(rest) ? rest : [rest];
    return [label + pad + first, ...more.map((line) => ' '.repeat(width + 2) + line)];
  });
}

/** 参数速查。 */
export const PARAMS = columns([
  ['批量', 'jobs: [{prompt}, {prompt}]  一次调用跑多组，自动并发'],
  ['只有一组', 'jobs 只放一个元素即可；参数都写在 job 里，没有顶层简写'],
  ['文生图', 'job 不带 images'],
  [
    '图生图',
    `job 带 images（最多 ${MAX_IMAGES} 张，插件安全上限），建议 ≤2 张；上游 2.2.0 传全部附件（>2 张只省略 prepare 预检字段）；编码前按 maxRequestBytes 逐张预算校验（默认 48 MiB，见 limits）`,
  ],
  [
    '横竖版',
    'ratio: "16:9" 或 "9:16"     web 通道生效，上游接受任意比例、就近落到 5 档之一；codex 通道忽略 ratio',
  ],
  [
    '尺寸',
    'size: "1024x1536"          web 通道只换算成最接近的 5 档比例，不保证精确像素、不会变形；codex 通道原样下发 size、忽略 ratio',
  ],
  [
    '分辨率',
    'resolution: "2k"           web 通道不改变实际像素（上游只按比例出图），保留为历史参数',
  ],
  ['透明底', '用提示词说：背景完全透明、不要画背景色。没有对应参数开关'],
  ['同题多张', 'n: 1 到 4'],
  ['动画GIF', 'animated: true     帧数写进 prompt，如 "10 帧，无缝循环"；size/resolution 会被忽略'],
  ['重活降并发', '多张大参考图的图生图很重，并发降到 1 到 2 更稳'],
  ['自动重试', '502 / 503 / 504 / 524 网关类错误会退避重试；4xx 不重试'],
  [
    '429 配额',
    'HTTP 429 且命中 insufficient_quota / no available image quota：上游账号池无可用图片额度，查 chatgpt2api 账号 OAuth 刷新、剩余额度与代理出口地区',
  ],
  [
    '请求体上限',
    'maxRequestBytes 见 limits（默认 48MiB，低于上游 50MB 硬限）；参考图编码前逐张计入预算，超限立即中止、不再读后续张',
  ],
  ['后台作业', 'background: true  任务多或耗时长时转后台，可 job_output 查进度'],
]);

/** 输出位置。只有一个参数 output，靠路径形态区分文件与文件夹。 */
export const OUTPUT = columns([
  ['一条规则', '带图片扩展名才是给它命名，不带就是文件夹'],
  ['省略', '{"prompt": "一只兔子"}      落默认目录，文件名自动'],
  ['给目录', '"output": "兔子"            落 兔子/，文件名自动'],
  ['给绝对目录', '"output": "D:/out/兔子"     指哪落哪，文件名自动'],
  ['给文件', '"output": "兔子/三视图.png" 就叫 三视图.png'],
  ['给绝对文件', '"output": "D:/out/兔子.png" 指哪落哪，就叫兔子.png'],
  ['要命名', '必须带图片后缀，漏了会被当成文件夹'],
  ['后缀', '只是「这是文件」的开关，不决定格式：写 .png 收到 JPEG 仍存 .jpg'],
  ['多张', 'n 大于 1 时派生 -2 -3'],
  ['不覆盖', '同名已存在时自动加 -2'],
  ['逐任务', '每个任务各写各的'],
  ['相对路径', '按输出根解析，爬出会报错'],
  ['绝对路径', '直接用，不拼接输出根'],
]);

/** 直接可抄的调用。agent 最容易卡在「参数长什么样」，给例子比给规则有效。 */
export const EXAMPLES = columns([
  ['一张图', '{"prompt": "白底三视图，橘黄色兔子"}'],
  ['多组', '{"jobs": [{"prompt": "正面"}, {"prompt": "侧面", "ratio": "16:9"}]}'],
  ['改图', '{"jobs": [{"prompt": "背景换成雪山日落", "images": ["D:/refs/a.jpg"]}]}'],
  ['指定文件', '{"jobs": [{"prompt": "...", "output": "兔子/三视图.png"}]}'],
  ['绝对路径', '{"jobs": [{"prompt": "...", "output": "D:/out/兔子.png"}]}'],
  ['分类目录', '{"prompt": "...", "output": "兔子"}'],
  ['目录加命名', '{"prompt": "...", "output": "兔子/三视图.png"}'],
  ['同题多张', '{"jobs": [{"prompt": "...", "n": 4}]}'],
  ['动画 GIF', '{"jobs": [{"prompt": "小章鱼跳舞，10 帧，无缝循环", "animated": true}]}'],
  ['透明底', '{"jobs": [{"prompt": "线稿图标，背景完全透明", "ratio": "1:1"}]}'],
  ['后台', '{"jobs": [...], "background": true}'],
]);

/** 展示规范。图片怎么排才不会被渲染破坏。 */
export const DISPLAY_RULES = columns([
  ['图片独立成段', '前后各留一个空行，否则会被并进文字段落或标题'],
  ['一格只放一个元素', '要么一张图，要么一段文字；单元格内不能换行，HTML 标签不解析'],
  ['图文相邻不用表格', '改用普通段落：文字、空行、图片、空行'],
  ['表格只有两种', '纯文字表，或「文字列 + 图列」的组合网格'],
  ['图宽等于列宽', '图列越多每张越小；只有一列图列时最大'],
  ['说明写进表头', '单元格放不下说明时，表头行是该列唯一能写字的位置'],
  ['只用纯 Markdown', '不用任何 HTML 标签'],
  ['路径用正斜杠 /', '反斜杠在 Markdown 里是转义符'],
  ['感叹号决定形式', '![](...) 直接出图，[](...) 只出可点文字'],
  ['方括号不是图注', '[] 里是 alt，图加载失败才显示，要配文就另起一段'],
]);

/** 模板 T1 到 T5。看图时选一个，不要混用。 */
export const DISPLAY_TEMPLATES = columns([
  [
    'T1 图文流',
    [
      '图最大、每张带文字时用，不用表格',
      '<文字> 空行 ![](<路径>) 空行 <文字>',
      '图注写在图片外，不要塞进方括号',
    ],
  ],
  ['T2 文字加图列', ['文字与图并排、图仍要大', '| <文字> | <图> |']],
  ['T3 一行多图', ['一行文字对多张图', '| <文字> | <图> | <图> |']],
  ['T4 多图网格', ['多图同屏对比，文字放表头', '| <文字> | <文字> |  下一行每格一张图']],
  ['T5 图加纯文字表', ['既要看细节又要清单，图逐张铺开、表格只放文字']],
]);
