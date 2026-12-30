# 依据：文字合同（2026-12-08，2026-12-30 对齐当前文案）

状态：生效

## 背景

模型可见的固定文字分散在工具 `description`、参数 `description`、`imagegen_info` 的速查文案（`src/tools/format-info.ts`）与 `locale/*.json`。本文记录当前实际文案，供后续维护者核对。

## 结论

### 工具 description

**`imagegen_create`**：

```
生成或修改图片，支持文生图与图生图，多任务自动并发，网关错误自动重试。
任务带 images 走图生图（第一张参考图是被改的主体），不带走文生图。返回可直接粘贴的 Markdown 图片引用。
参数或排版不确定先调 imagegen_info。
像素由上游决定：web 通道 size 只换算比例、resolution 不改像素（codex 通道反过来用 size、忽略 ratio）；横竖版用 ratio；animated 的帧数必须写进 prompt，尺寸由上游决定；n 最多 4，参考图最多 16 张（建议 ≤2 张大图并降并发，编码前按请求体上限逐张校验）。
写动作：落盘到 output 目录，同名自动加 -2 不覆盖。单次调用 50 秒到 6 分钟；任务多时先置 background 转后台作业。
```

**`imagegen_info`**：

```
返回参数速查、输出位置规则、Markdown 排版规范与当前配置。
不确定参数怎么传、图片要放哪、多张图怎么排才不被渲染破坏，先调这个。
返回纯文本，不是 JSON。
```

### `imagegen_create` 参数 description

| 参数 | description |
|---|---|
| `jobs` | 任务数组，每组是一次生图/改图请求 |
| `jobs[].prompt` | 画什么。写主体、风格、构图、光线 |
| `jobs[].images` | 参考图路径（建议绝对路径，或 http(s)/data: URL；相对路径按宿主 cwd 解析）。给了走图生图，不给走文生图。多图时第一张是被改的主体；最多 16 张，编码前按 maxRequestBytes 逐张预算校验，大图建议 ≤2 张并降并发 |
| `jobs[].output` | 写到哪：带图片扩展名才是给它命名，不带就是文件夹。支持绝对路径（如 "D:/out/兔子.png"）和相对路径（按输出根解析）。例 "兔子"（目录）/ "D:/out/兔子.png"（绝对路径文件） |
| `jobs[].n` | 这一组出几张，1-4，默认 1 |
| `jobs[].animated` | 动画 GIF。true 时提示词末尾追加多帧硬约束，且忽略 size/resolution（动图尺寸由上游决定，实测约 300~440px）。帧数请写进 prompt（如「10 帧，无缝循环」）。耗时 50~65 秒，比静态图慢；上游偶发内容防护拒绝（约 5%），原样重发即可 |
| `jobs[].ratio` | 画面比例（5 档），默认 1:1。web 通道生效，codex 通道忽略它。横竖版用它，不要用 size |
| `jobs[].resolution` | 历史参数：web 通道不改像素（上游只按比例出图），方形时保持 1:1；codex 通道会下发对应 size |
| `jobs[].size` | web 通道只换算画面比例（就近匹配 5 档），不保证精确像素、不会变形；codex 通道原样下发给上游；选比例优先用 ratio |
| `jobs[].model` | 图片模型。默认 auto，服务端自行决定 |
| `concurrency` | 并发路数，1-6，默认 3 |
| `background` | 任务多或耗时长时置 true，转后台作业；不置则同步等待。超过 4 张、或带参考图、或用户提到"慢慢来或别等"时，置 true。返回 jobId，之后用 job_output 查进度、job_kill 取消 |

与参考图/画幅相关的 `imagegen_info` 速查行（`src/tools/format-info.ts` 的 `PARAMS`）与上表同义：

- 图生图：`job 带 images（最多 16 张，插件安全上限），建议 ≤2 张；上游 2.2.0 传全部附件（>2 张只省略 prepare 预检字段）；编码前按 maxRequestBytes 逐张预算校验（默认 48 MiB，见 limits）`
- 横竖版：`ratio: "16:9" 或 "9:16"     web 通道生效，上游接受任意比例、就近落到 5 档之一；codex 通道忽略 ratio`
- 尺寸：`size: "1024x1536"          web 通道只换算成最接近的 5 档比例，不保证精确像素、不会变形；codex 通道原样下发 size、忽略 ratio`
- 分辨率：`resolution: "2k"           web 通道不改变实际像素（上游只按比例出图），保留为历史参数`
- 请求体上限：`maxRequestBytes 见 limits（默认 48MiB，低于上游 50MB 硬限）；参考图编码前逐张计入预算，超限立即中止、不再读后续张`

### locale 文案

**`locale/zh.json`**：

```json
{ "meta": { "title": "图片生成", "description": "支持后台作业、进度上报与模型可见输出的图片生成与编辑。" } }
```

**`locale/en.json`**：

```json
{ "meta": { "title": "Image generation", "description": "Generate and edit images with background jobs, progress reporting, and model-visible outputs." } }
```

## 影响

文案以本文件为准。修改时需同步更新：
- `src/tools/create-images.ts` 的工具 `description` 与参数 `description`
- `src/tools/info.ts` 的 `description`
- `src/tools/format-info.ts` 的 `PARAMS` / `OUTPUT` / `DISPLAY_RULES` / `DISPLAY_TEMPLATES` / `EXAMPLES`（`imagegen_info` 返回的文案）
- `locale/zh.json` 与 `locale/en.json`
- 本文件

`pnpm run check:release` 校验 locale 文件存在且 `meta.title` 非空，但不比对文案内容。
