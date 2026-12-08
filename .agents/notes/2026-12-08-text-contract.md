# 依据：文字合同（2026-12-08）

状态：生效

## 背景

模型可见的文字分散在工具 `description`、参数 `description`、`locale/*.json` 三处。本文记录当前实际文案，供后续维护者核对。

## 结论

### 工具 description

**`imagegen_create`**：

```
生成或修改图片，支持文生图与图生图，多任务自动并发，网关错误自动重试。
任务带 images 走图生图（第一张参考图是被改的主体），不带走文生图。返回可直接粘贴的 Markdown 图片引用。参数或排版不确定先调 imagegen_info。
size 只取比例不保证精确像素，横竖版用 ratio；animated 的帧数必须写进 prompt，尺寸由上游决定；n 最多 4，images 最多 2 张。
写动作：落盘到 output 目录，同名自动加 -2 不覆盖。单次调用 50 秒到 6 分钟；任务多时先置 background 转后台作业。
```

**`imagegen_info`**：

```
返回参数速查、输出位置规则、Markdown 排版规范与当前配置。
不确定参数怎么传、图片要放哪、多张图怎么排才不被渲染破坏，先调这个。
返回纯文本，不是 JSON。
```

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
- `src/tools/create-images.ts` 的 `description`
- `src/tools/info.ts` 的 `description`
- `locale/zh.json` 与 `locale/en.json`
- 本文件

`pnpm run check:release` 校验 locale 文件存在且 `meta.title` 非空，但不比对文案内容。
