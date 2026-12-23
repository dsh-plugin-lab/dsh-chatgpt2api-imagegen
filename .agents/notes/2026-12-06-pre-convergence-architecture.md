# 依据：四路独立审查的中间结论（2026-12-06）

状态：已归档——收敛为 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)，本文仅存审查过程与未采纳的方案。

> 历史输入，已被终稿取代（终稿见 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)）。

> 注意：本文写于图片回传功能放弃之前。文中关于 `attach.ts`、`ctx.attachments`、`ImageBlock` 回传链路的描述已不再反映当前实现。图片回传已放弃，原因：宿主只对 `read_image` 工具渲染图片画廊。当前输出形态为纯文本（路径 + Markdown 引用）。

## 背景

插件化设计分两轮：先由三路审查（架构分层 / 组织规范 / 技术可行性）给意见，修正一版；
再补上游契约审查，发现能力声明与上游严重不符。四路结论在收敛时发生冲突，最终裁决记入
`.agents/notes/` 与 `docs/ARCHITECTURE.md`。

## 本文与终稿的差异

终稿推翻了本文的四处主张：

- `provider.ts` 抽 `ImageProvider` 接口 → **不抽**（只有一个上游，接口是猜的）
- 顶层保留 10 个默认值参数 → **删**（DSH schema 不支持 `dependentRequired`，两套值无处校验）
- `exports` 导出 `./icon` → **不导出**（宿主二选一，6 个真实插件都用 `package.json` 的 `icon` 字段）
- 并发闸门 4→6 → **维持 4**（带真参考图的图生图并发 3 就会 524）

## 影响

本文不再指导实施。设计以 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) 为准。

## 零、审查结论摘要

| 审查 | 结论 | 已采纳的关键意见 |
|---|---|---|
| 架构 | 通过，小幅修订 | 合并 jobs/attachments 为 3 层；`infoSections()` 移出 Provider 接口 |
| 规范 | 缺少必需文件 | 补齐 locale/icon/cordis.patch.yml/README/AGENTS.md 等；`exports` 补 `./icon` |
| 技术 | 可行，风险可控 | **闸门保守留 4 不上调**；`AbortSignal.any` 合并取消；补 4 项测试 |
| **上游契约** | **存在严重偏差** | **模型数量 4→1**；比例 7→5；移除 quality 字段；SSE 帧格式只保留新版 |

**最重要的一条修订**：上游调研发现 imagegen-mcp 声称的能力与上游实际能力严重不符。上游只支持 1 个可配置的图片模型（`gpt-image-2.6`），但 imagegen-mcp 声称支持 4 个；上游只支持 5 档比例，但 imagegen-mcp 声称支持 7 档。**插件化时必须修正这些偏差**。

## 一、设计目标

1. **后台运行**：长任务不阻塞 agent，支持进度查询与取消
2. **模型可见**：生成的图片作为 `ImageBlock` 进入模型上下文
3. **配置灵活**：凭据、输出目录、并发度通过配置卡片管理
4. **架构清晰**：核心逻辑与宿主解耦，便于测试与未来扩展

## 二、分层架构

**采用 3 层结构**（原 4 层，按架构审查意见合并 `jobs/` 与 `attachments/` 到工具层）：

```
┌─────────────────────────────────────────────────────────┐
│  src/index.ts          插件入口 apply(ctx, config)      │
│                        注册工具、生命周期、事件          │
└────────────────────────┬────────────────────────────────┘
                         ↓ 单向依赖，禁止反向
┌─────────────────────────────────────────────────────────┐
│  src/tools/            工具层 + 宿主服务适配             │
│   ├─ create-images.ts  图片生成工具（同步/后台分支）     │
│   ├─ info.ts           信息查询工具                      │
│   ├─ job-spec.ts       JobSpec 构建（→ ctx.jobs）        │
│   ├─ progress.ts       进度行格式化                      │
│   └─ publish.ts        ImageBlock 发布（→ ctx.attachments）│
└────────────────────────┬────────────────────────────────┘
                         ↓ 单向依赖，禁止反向
┌─────────────────────────────────────────────────────────┐
│  src/core/             核心逻辑层（零 @deepseek-ai/* 依赖）│
│   ├─ provider.ts       ImageProvider 接口 + 能力声明      │
│   ├─ upstream.ts       chatgpt2api 实现：SSE/重试/探测    │
│   ├─ job.ts            归一化 → 路由 → worker池 → 闸门    │
│   ├─ storage.ts        落盘(wx) / 魔数识别 / 参考图编码   │
│   ├─ size.ts           尺寸与比例归一化                   │
│   ├─ report.ts         Markdown 排版（纯函数）            │
│   └─ config.ts         常量                               │
└─────────────────────────────────────────────────────────┘
```

**为什么合并**：`jobs/` 和 `attachments/` 本质都是「与宿主服务交互的适配器」，各只有 1-2 个文件，且与 `create-images.ts` 是 1:1 调用关系而非共享服务。单独成层增加理解成本，不带来抽象收益。

### 2.1 core 层零宿主依赖的执行边界

架构审查指出需明确「允许什么」而不只是「禁止什么」：

| 允许 | 禁止 |
|---|---|
| 纯函数式错误类（`class ImageGenError extends Error`） | `import { ... } from '@deepseek-ai/*'` |
| Node 内建模块（`node:fs`、`node:crypto`、`node:path`） | 任何 `ctx.*` 服务引用 |
| **抛出**带 code 的错误供上层归类 | **记录**日志（日志是工具层职责） |
| 纯类型定义 | 宿主事件的发射或监听 |

这条红线要能机检，建议加 `scripts/check-deps.mjs`：

```js
// 扫描 src/core/**/*.ts，任何 @deepseek-ai/* 的 import 即失败
const HOST_SCOPE = /from\s+['"]@deepseek-ai\//
```

## 三、关键设计决策

### 3.1 Provider 接口（已按审查简化）

**架构审查意见**：`infoSections()` 是展示逻辑，不属于 Provider 职责，且会让 `InfoSection` 类型泄漏到 core 层。**已移除**。

**上游契约审查发现**：imagegen-mcp 声称的能力与上游实际能力严重不符：
- **模型数量**：声称 4 个（gpt-image-2/2.6/2.6-flare/2.6-sunburst），实际只有 1 个可配置模型（gpt-image-2.6）
- **比例支持**：声称 7 档（含 3:2/2:3），实际只支持 5 档（1:1/16:9/9:16/4:3/3:4）
- **quality 字段**：声称是质量控制，实际只是追加到提示词里
- **SSE 帧格式**：同时支持新旧两种格式，实际上游 ≥2.1 只发新版信封格式

**插件化时必须修正这些偏差**，Provider 接口反映上游真实能力：

```ts
// src/core/provider.ts —— 只声明能力与数据，不含展示
export interface ImageProvider {
  readonly id: string
  readonly capabilities: {
    models: readonly string[]        // 实际只有 1 个可配置模型
    sizes: readonly string[]         // 上游支持的尺寸列表
    ratios: readonly string[]        // 只保留上游实际支持的 5 档
    resolutions: readonly string[]   // 1k/2k/4k
    supportsAnimated: boolean        // 上游不支持动画，始终为 false
  }
  /** 文生图。AsyncIterable 是 SSE 流的自然映射，不是批量数组。 */
  generate(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<ImageChunk>
  /** 图生图。 */
  edit(req: EditRequest, signal?: AbortSignal): AsyncIterable<ImageChunk>
  /** 健康检查与模型探测。不可达时返回 ok:false，不抛错。 */
  probe(): Promise<ProbeResult>
}
```

展示由工具层统一拼装：

```ts
// src/tools/info.ts —— 通用段 + provider 能力段
function buildInfo(provider: ImageProvider): string {
  return [
    COMMON_SECTIONS.output,      // 路径规则（与上游无关）
    COMMON_SECTIONS.display,     // Markdown 规范
    COMMON_SECTIONS.templates,   // 展示模板 T1-T5
    COMMON_SECTIONS.pick,        // 选型建议
    renderCapabilities(provider.capabilities),   // 由能力表渲染
  ].join('\n\n')
}
```

这样接第二个上游时不必复制整份文案。

**为什么用 `AsyncIterable` 而不是 `Promise<ImageChunk[]>`**：上游逐帧推 SSE，批量接口会强制等全部帧到齐，失去流式意义，也做不了中途取消。

### 3.2 后台作业策略

```ts
// 按请求类型区分阈值（架构审查 m3 采纳）
const threshold = hasReferenceImages ? 3 : 8
const background = args.background ?? totalImages > threshold
```

| 场景 | 阈值 | 理由 |
|---|---|---|
| 纯文生图 | 8 张 | 轻请求，单张约 15-30s |
| 含参考图的图生图 | 3 张 | 请求体可达 7MB，且并发 3 就会 524 |

**进度行**（单行替换语义）：

```
[3/8] ✓5 ✗1 ⏳2 — next: group 4 (3 images)
```

不锁定「当前组」——多组并发时无单一当前组，报在途数与下一组更准确。

**增量输出 vs 终态交付**：

| 内容 | 通道 | 理由 |
|---|---|---|
| 每张落盘后一行 | `job.append()` | 事件驱动，模型可边跑边用路径 |
| 最终 Markdown 报告 | `JobOutcome.result` | 一次性交付，不受 ring 截断 |
| `outputLimitBytes` | 32 KiB | 32 张图报告约 6.4KB，留足余量 |

**取消链**（技术审查 M3 采纳）：用 `AbortSignal.any([external, timeoutSignal])` 合并，Node 20+ 原生支持，不必手写事件桥接。

```
job_kill → JobHooks.cancel() → controller.abort()
  → AbortSignal.any 传播 → fetch 中断 → 闸门 finally 释放
```

已落盘的图**保留**（用户可能就要这些），报告标注 cancelled 与已完成数。

### 3.3 并发控制（已按技术审查下调）

```
Layer 1  进程级闸门  maxGlobalConcurrency = 4（维持，不上调）
         └─ 所有上游请求共享，跨 agent、跨 job，总量的唯一权威
Layer 2  单次调用 worker 池  concurrency 参数（默认 3，上限 6）
Layer 3  ctx.jobs  maxConcurrentJobsPerOwner（宿主默认 10）
```

**修订说明**：原方案建议 4→6，技术审查指出——12 路轻请求（纯提示词或 1×1 假参考图）确实未触顶，但**带多张真参考图的图生图请求体可达 7MB，并发 3 就会 524**。轻请求的结论不能外推到重请求。**采纳保守方案：维持 4**。

若将来要上调，前置条件是按请求类型分池，而不是简单调大数字。

**不给后台作业单独配额**：两层配额会让「同步 + 后台混合」的总量不可预测。排队是预期行为。

### 3.4 图片回传策略

**关键发现（已核实源码）**：DSH 已内置图片渲染，插件**不需要写任何 UI 代码**。

`@deepseek-ai/dsh-client-ui-attachment` 在 `src/client/index.ts:44-46` 把 `MessageImages`
注册到 `tool.call.images` slot（priority 100）。也就是说工具结果里的 `ImageBlock`
会在工具调用卡片里自动渲染成缩略图，可点开放大。

链路：

```
生成字节
  → 写文件（必定成功，用户要的可靠产物）
  → ctx.attachments.saveImage()（best-effort，逐张 try/catch）
  → output.render() 返回 [{type:'image', attachment: ref}, …]
      ├─ 多模态模型：直接看见图
      ├─ 纯文本模型：拿到占位符（不报错）
      └─ 用户：在工具卡片里看到缩略图，无需模型转述
```

这意味着「让用户看图」这个问题**没有额外成本**——只要发 `ImageBlock` 就够了。

三个已确认的限制：

1. **`maxImagesPerMessage` / `maxMessageImageBytes`**：具体上限未实测，待验证。
   策略：**只给前 N 张发 `ImageBlock`**，其余仅路径。N 的默认值待实测后定，暂定 4。
2. **`saveImages()` 批量超限整体抛错**（源码注释明确「Validation failures start no writes」）
   → 必须用单张 `saveImage()` 逐张存，存不下降级为纯路径；文本摘要始终完整。
3. **GIF**：模型只看第一帧（**未验证**，取决于具体模型实现）。保守做法不发 `ImageBlock`，
   只给路径 + 帧数。待实测后可放宽。

### 3.5 哪些硬编码可以改成动态读取

**结论：只有模型名值得动态化，其余必须写死。**

依据是对上游 `chatgpt2api` 的实际勘察：`/v1/models`（`internal/handler/catalog.go:21`）
是唯一可用的能力探测端点，它返回模型 id 列表，图片模型带 `type:"image"` 标记。
但它**不返回**尺寸、比例、分辨率、并发上限——这些在上游是代码里的枚举或 admin 配置。

**关键细节：`auto` 是合法值，不要当成虚假别名删掉。**

上游 `service/ai.go:345-346` 在 `IsImageModel()` 检查**之前**先做这一步：

```go
if request.Model == "" || request.Model == "auto" {
    request.Model = s.config.ImageModelName
}
```

所以 `auto` 的语义是「交给服务端决定用哪个模型」，这是合法且推荐的默认值。
它与 `gpt-image-2` / `2.6-flare` / `2.6-sunburst` 那三个**不存在于上游**的别名性质完全不同：
前者是服务端认识的关键字，后者是客户端自己编的名字。

由此推出模型列表的正确形态：

```
auto                       ← 保留。服务端认得，且是推荐默认值
<上游 /v1/models 探测到的图片模型 id>   ← 动态填充
```

**不要**保留那三个编造出来的别名。它们会被 `IsImageModel()` 的字符串相等比较拒掉。

| 参数 | 建议 | 理由 |
|---|---|---|
| `IMAGE_MODELS` | **`auto` 写死 + 探测结果动态填充** | `/v1/models` 可达且可靠；`auto` 是服务端关键字 |
| `IMAGE_SIZES` | 写死 | 纯客户端概念，上游无端点 |
| `RATIOS` | 写死 | 上游硬编码 5 档，无端点 |
| `RESOLUTIONS` / `SQUARE_SIZES` | 写死 | 纯客户端映射 |
| 并发上限 | 写死 | 上游只在 admin 端点暴露，MCP 无权访问 |
| `n` 上限（4） | 写死 | 上游代码硬限 |
| 请求体上限（50MB） | 写死 | admin 端点不可达 |
| 超时 | 写死 | 纯客户端值 |

**为什么不全部动态化**：写死的值在上游变更时会**静默失效**；动态读取则会在上游不可达时
**硬失败**。模型列表变化频繁且端点在，所以动态；比例枚举三年没变过且端点不在，所以写死。

**顺带修掉的上游偏差**（上游契约审查发现，属 Critical）：

| 项 | 客户端现在声称 | 上游实际 |
|---|---|---|
| 模型 | 4 个（`gpt-image-2` / `2.6` / `2.6-flare` / `2.6-sunburst`） | **1 个可配置名**，`IsImageModel()` 只做字符串相等 |
| 比例 | 7 档（多 `3:2` / `2:3`） | **5 档**（1:1 / 4:3 / 3:4 / 16:9 / 9:16），其余就近匹配 |
| `quality` | 结构化质量控制 | **只是拼进提示词的一句话** |
| SSE 帧 | 兼容新旧两种 | ≥2.1 只发信封帧，旧格式是死代码 |

这四条会让用户以为有得选、实际没有。插件化时**必须一并修正**，否则是把虚假选择搬进新家。

## 四、目录结构

```
dsh-imagegen/
├── src/
│   ├── index.ts                 # 插件入口
│   ├── core/                    # 零宿主依赖
│   │   ├── index.ts
│   │   ├── provider.ts
│   │   ├── upstream.ts
│   │   ├── job.ts
│   │   ├── storage.ts
│   │   ├── size.ts
│   │   ├── report.ts
│   │   └── config.ts
│   └── tools/
│       ├── create-images.ts
│       ├── info.ts
│       ├── job-spec.ts
│       ├── progress.ts
│       └── publish.ts
├── test/                        # vitest
├── locale/{en,zh}.json          # 插件仓必需
├── docs/
│   ├── ARCHITECTURE.md          # 本文
│   ├── PLUGIN-PLAN.md           # 迁移方案
│   └── PUBLISHING.md            # 插件仓必需（见 org criteria）
├── scripts/
│   ├── check-release.mjs        # 插件仓必需（模板已带）
│   ├── release-guard.mjs        # 插件仓必需（模板已带）
│   └── check-deps.mjs           # 本项目自加：core 层依赖方向
├── .agents/notes/               # 决策记录
├── .github/workflows/           # 模板已带
├── package.json
├── tsconfig.json
├── cordis.patch.yml             # 插件仓必需
├── icon.svg                     # 插件仓必需
├── README.md                    # 插件仓必需（双语 tagline）
├── AGENTS.md                    # 插件仓必需
├── LICENSE
├── pnpm-workspace.yaml          # 插件仓必需
└── .gitattributes

# 注意：以下文件**不属于**插件仓，由组织仓 .github 回退提供，不要建：
#   CONTRIBUTING.md  SECURITY.md  CODE_OF_CONDUCT.md  SUPPORT.md
#   PULL_REQUEST_TEMPLATE.md  .github/ISSUE_TEMPLATE/*
# 实测：dsh-zhihu-search / dsh-ds-balance / dsh-workbuddy-bridge 三个仓都没有这些文件，
# 且 scaffold 模板里也没有。建了反而会遮蔽组织统一版本，各仓从此各自漂移。
```

## 五、实施顺序

前 4 步不碰宿主，可独立验证：

1. **平移 core**：`src/*.mjs` → `src/core/*.ts`，零宿主依赖，68 项 selftest 全保留
2. **`upstream` 支持外部 AbortSignal**：`AbortSignal.any` 合并
3. **`job.ts` 加进度回调与增量落盘**：`onImageSaved(file, group, index)` + `signal`
4. **`report.ts` 拆出 `formatPartialReport`**：支持 cancelled 标记
5. **插件骨架 + 规范必需文件**：`index.ts`、`Config`、locale、icon、README、AGENTS.md
6. **工具迁移**：`create_images` 改 `defineTool`，`info` 拼接通用段 + 能力段
7. **后台作业**：`JobKindMap` 合并 + `job-spec.ts` + 进度 + 取消
8. **图片回传**：逐张 `saveImage` + 限 4 张 `ImageBlock` + GIF 降级
9. **配置卡片**（可选）
10. **迁移与并存**：停 MCP 托管块，装 bundle，保留 `install.ps1` 回退

## 六、待补充的测试（技术审查建议）

| 编号 | 测试 | 等级 |
|---|---|---|
| T1 | 取消后闸门释放（`finally` 确实跑到） | Critical |
| T2 | HMR 模拟：重载后闸门归零、无泄漏 | Major |
| T3 | 外部 `AbortSignal` 与内部 timeout 合并 | Major |
| T8 | lint 规则禁止 `src/core/` import `@deepseek-ai/*` | Major |

T1 和 T2 尤其重要——闸门是模块级状态，泄漏会**静默**降低吞吐，不会报错。

## 七、仍待确认

1. **MCP 双入口是否维护**：技术审查推荐保留（`Export "./core"` 已写进 package.json）
2. **是否做 UI 卡片**：v1 建议不做，先用 `ImageBlock` + 通用结果视图
3. **`maxImageBlocks` 是否要做成配置项**：当前硬编码 4，取决于用户是否需要按模型调整
