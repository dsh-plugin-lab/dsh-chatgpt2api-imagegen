# 依据：从 MCP 迁移到插件的方案输入（2026-12-06）

状态：已归档——结论并入 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)，本文保留上游偏差的完整证据链。

> 历史输入，已被终稿取代（终稿见 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) 与迁移完成记录）。

> 注意：本文写于图片回传功能放弃之前。文中关于 `attach.ts`、`ctx.attachments`、`ImageBlock` 回传链路的描述已不再反映当前实现。图片回传已放弃，原因：宿主只对 `read_image` 工具渲染图片画廊。当前输出形态为纯文本（路径 + Markdown 引用）。

## 本文的用途

记录迁移前对上游 `chatgpt2api` 的勘察结果、迁移路径推演、以及当时的风险清单。
终稿只留结论，证据留在这里。

依据：DSH 运行时实测（0.2.3-alpha.4）+ `dsh-plugins` 仓库 6 个插件源码 + imagegen-mcp 0.13.1 源码。

## 一、结论先行

**能做，而且值得做。** 但不是「把 MCP 包装成插件」这么简单——真正的收益来自三件 MCP 架构*结构上做不到*的事：

| 能力 | 现在的 MCP | 插件化之后 | 为什么 MCP 做不到 |
|---|---|---|---|
| 后台运行 | 阻塞到出图，最长 660s 超时 | `ctx.jobs` 托管，边跑边看进度，可 `job_kill` | MCP 子进程拿不到宿主服务，`ctx.jobs` 无从调用 |
| 模型「看见」图 | 只能拿到路径和文字 | `ImageBlock` 进 tool-result，多模态模型直接看 | MCP content 只有 text/image-base64，进不了宿主的 attachment 体系 |
| 配置与凭据 | 环境变量 + `install.ps1` 改 YAML | 原生配置卡片，凭据库，改完即生效 | MCP 无 UI 接缝 |

**关键前提（决定实施顺序）**：后台运行依赖 `ctx.jobs`，而 MCP 子进程调不到它。所以**插件化是后台运行的前置条件**，不是可选项。

## 二、当前架构与目标架构

### 2.1 现在

```
DSH profile (cordis.patch.yml L402-427)
  └─ @deepseek-ai/dsh-mcp-client  serverName: imagegen
       └─ stdio 子进程  E:/nodejs/node.exe src/index.mjs
            ├─ tools.mjs      MCP tool 注册 (zod schema)
            ├─ job.mjs        归一化 → 路由 → worker池 → 进程闸门
            ├─ upstream.mjs   SSE 解析 + 重试 + 模型探测
            ├─ storage.mjs    落盘(wx) + 魔数识别 + 参考图编码
            ├─ size.mjs       尺寸/比例归一化
            ├─ report.mjs     Markdown 排版（纯函数）
            └─ config.mjs     环境变量 + 常量
```

配置与密钥走 `expandTemplates` + `${credential:CHATGPT2API_API_KEY}`，托管块由 `install.ps1` 维护。

### 2.2 目标

```
DSH profile
  └─ dsh-imagegen (bundle, cordis.patch.yml)
       ├─ Host: src/index.ts        apply(ctx, config)
       │    ├─ tools/create-images.ts   defineTool + 背景分支
       │    ├─ jobs/spec.ts             buildImageJobSpec → ctx.jobs
       │    ├─ core/  ← 从现有 src/*.mjs 平移（保持零 Cordis 依赖）
       │    │    ├─ upstream.ts  storage.ts  size.ts  report.ts  config.ts
       │    ├─ attachments/publish.ts   saveImage → ImageBlock
       │    └─ Config (schemastery)     上限、默认值、开关
       └─ Client: src/client/index.tsx  配置卡片（凭据 + 输出目录 + 并发）
```

**分层纪律**：`core/` 不得 import 任何 `@deepseek-ai/*`。这是把现有 68 项 selftest 原样保留下来的唯一办法，也是未来换上游时不牵动宿主的前提。

已核对的宿主包名（写代码时照抄，别凭印象）：`@deepseek-ai/dsh-tools`（`defineTool`）、`@deepseek-ai/dsh-jobs`（`ctx.jobs` 契约，类型从 `@deepseek-ai/dsh-jobs/view` 取）、`@deepseek-ai/dsh-home-paths`（`dshPath` / `dshHomePath`）、`@deepseek-ai/schemastery`（配置 schema）、`@deepseek-ai/cordis`（`Context`）。

## 三、四项改造

### 3.1 插件骨架

最小可用形态（Host-only，无 UI）就能跑：

```json
{
  "name": "dsh-imagegen",
  "version": "0.14.0",
  "type": "module",
  "exports": { ".": "./lib/index.js", "./locale/*.json": "./locale/*.json", "./icon": "./icon.svg" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "engines": { "node": ">=20", "dsh": "^0.2.3-alpha.4" }
}
```

> 版本号必须带上 prerelease 后缀。本机实测运行版本是 `0.2.3-alpha.4`；写成 `^0.2.3` 会因不匹配 prerelease 而被判 `incompatible-version` 直接装不上。`engines.dsh` 一旦存在就单独决定兼容性，此时 `peerDependencies` 里的 dsh 范围被忽略。

```yaml
# cordis.patch.yml
- insert:
    - id: dsh-imagegen
      name: dsh-imagegen
```

```ts
export const name = 'imagegen'
export const inject = ['tools']
// dshPath 来自 @deepseek-ai/dsh-home-paths；'data' 类别是用户产物的归属地
export const Config = z.object({
  apiKeyRef: z.string().role('credential-ref').default('CHATGPT2API_API_KEY').volatile(),
  baseUrl: z.string().default('http://127.0.0.1:3000/v1'),
  outputRoot: z.string().default(dshPath('data', 'imagegen', 'output')),
  maxGlobalConcurrency: z.natural().default(4),   // 维持 4，理由见 §3.3
  defaultModel: z.string().default('gpt-image-2.6'),
  timeoutMs: z.natural().default(600_000),
})

export function apply(ctx: Context, config: Config): void {
  ctx.effect(() => {
    const state = createState(config)          // 缓存/闸门/AbortController 表，全部在此创建
    const disposers = [ctx.tools.register(createImagesTool({ ctx, config, state }))]
    return () => { for (const d of disposers.reverse()) d?.(); state.dispose() }
  }, 'imagegen: lifecycle')
}
```

红线（沿用 dsh-plugins 的既有纪律）：**模块顶层零可变状态**，否则 HMR 后新旧两代共用闸门与缓存。

### 3.2 后台运行（`ctx.jobs`）

已实测确认本 profile 挂载了 jobs 服务（`job_list` / `job_output` / `job_kill` 工具可用），`JobKindMap` 可通过声明合并扩展。

```ts
declare module '@deepseek-ai/dsh-jobs/view' {
  interface JobKindMap { image: 'image' }
}
```

**何时转后台**——推荐「显式开关 + 总量兜底」：

```ts
const AUTO_BG_THRESHOLD = 8                     // 总图片数超过即自动后台
const totalImages = rawJobs.reduce((s, j) => s + (j.n ?? 1), 0)
const background = args.background === true || totalImages > AUTO_BG_THRESHOLD
```

理由：1~2 张约 30~60s，同步返回报告最省一轮往返；8 张以上可能 5~10 分钟，必须转后台否则撞客户端超时。纯阈值不够准（1 组 n=4 的图生图可能比 8 组 n=1 还慢），所以保留显式开关让模型覆盖。

**进度行**（单行替换语义，不是追加）：

```
[3/8] ✓5 ✗1 ⏳2 — group 4: 1/3 images
```

并发时不要锁定「当前组」（多组同时跑），改为报在途数 + 下一组：

```
[3/8] ✓5 ✗1 ⏳2 — next: group 4 (3 images)
```

**增量输出 vs 最终交付**——两者分工明确：

| 内容 | 通道 | 理由 |
|---|---|---|
| 每张图落盘后一行 `![img](path) #1-2 1024x1024 1.2MB` | `job.append()` | 事件驱动、低延迟，模型可边跑边用路径 |
| 最终 Markdown 报告 | `JobOutcome.result` | 一次性交付，不受 ring `retainBytes` 截断 |
| `outputLimitBytes` | `32 * 1024` | 32 张图的表格 + 引用约 6.4KB，留足余量 |

**取消链**：`job_kill` → `JobHooks.cancel()` → `AbortController.abort()` → `callUpstream(signal)` → fetch 中断。已落盘的图**保留**（用户可能就要这些），报告里标注 cancelled 与已完成数量；`callUpstreamLimited` 的 `finally` 已保证闸门不泄漏。

### 3.3 三层并发如何共存

```
Layer 1  进程级闸门  maxGlobalConcurrency = 4（维持，不上调）
         └─ 所有上游请求共享，跨 agent、跨 job；这是总量的唯一权威
Layer 2  单次调用 worker 池  concurrency（默认 3，上限 6）
Layer 3  ctx.jobs  maxConcurrentJobsPerOwner（默认 10，宿主配置）
```

**保持单层闸门**。不要给后台作业单独配额——两层配额会让「同步 + 后台混合」的总量不可预测。排队是预期行为，不是缺陷：一个 agent 起 5 个后台作业会把其他 agent 的同步调用挤到队尾，但总量恒定。

**为什么不上调**：12 路轻请求（纯提示词 / 1×1 假参考图）确实未触顶，但 AGENTS.md 同时记明
**带真参考图的图生图请求体可达 7MB，并发 3 就会 524**。轻请求的结论不能外推到重请求，
所以维持 4。若将来要上调，前置条件是按请求类型分池，而不是简单调大数字。

### 3.4 图片回传（`ctx.attachments`）

**已核实的关键事实**：DSH 自带图片渲染，插件**不需要写 UI**。
`@deepseek-ai/dsh-client-ui-attachment` 的 `src/client/index.ts:44-46` 把 `MessageImages`
注册到 `tool.call.images` slot。工具结果里的 `ImageBlock` 会在工具卡片里自动变成缩略图，
可点开放大。所以「让用户方便看图」这件事的额外成本是**零**——发 `ImageBlock` 就够了，
不需要右侧面板、不需要客户端插件、不需要自定义 Chat 行。

链路：

```
生成字节
  → 写文件（必定成功，用户要的可靠产物）
  → ctx.attachments.saveImage()（逐张 best-effort，受 imageLimits 约束）
  → output.render() 返回 [{type:'image', attachment: ref}, …]
      ├─ 多模态模型：直接看见图
      ├─ 纯文本模型：拿到占位符，不报错
      └─ 用户：工具卡片里自动出缩略图
```

**模型能否真的看见**——能，但有条件，依据 `dsh-llm` 源码：工具结果里的 `ImageBlock` 会被投影进模型请求；只要该路由的 `inputModalities` 含 `image`。纯文本路由会得到占位符 `[image omitted because this model accepts text only; attachment sha256:...]`。


三个必须处理的限制：

1. **`maxImagesPerMessage` / `maxMessageImageBytes`**：12 张全发会失败，且爆 context。**只给前 4 张发 `ImageBlock`**，其余仅落盘 + 路径。
2. **`saveImages()` 批量遇超限整体抛错**：要逐张 try/catch，能存几张存几张，存不下降级为纯路径。文本摘要必须始终完整。
3. **GIF**：`ImageMediaType` 认 `image/gif`，但模型只看第一帧。**GIF 不发 `ImageBlock`**，只给路径 + 帧数说明。

## 四、`info` 工具拆分

现有 `info` 输出 7 个段落，其中一半与上游无关，可以完全复用：

| 段落 | 归属 | 处置 |
|---|---|---|
| `output` 路径规则 | 通用 | 平移 |
| `display` Markdown 规范 | 通用 | 平移 |
| `templates` 展示模板 T1-T5 | 通用 | 平移 |
| `pick` 选型建议 | 通用 | 平移 |
| `columns()` / `displayWidth()` | 通用 | 平移（中文双宽对齐，别重写） |
| 头部（版本/上游/后端/模型） | 适配层 | 由 provider 提供 |
| `ratio` / `resolution` / `size` | 适配层 | 由 provider 能力表提供 |
| 透明底说明 | chatgpt2api 特有 | 由 provider 提供 |
| `examples` / `params` | 适配层 | 由 provider 提供 |

即：`info` 由「通用段 + provider 段」拼接。这样未来接第二个上游时不用复制整份文案。

## 五、上游绑定怎么解

> 本节已按上游契约审查 + 动态读取调研修订。权威版本见 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)。

现有架构的实质缺陷有两层：

**第一层：能力声明与上游不符**（Critical，上游勘察确认）

| 项 | 客户端声称 | 上游实际 | 后果 |
|---|---|---|---|
| 模型 | 4 个 | **1 个可配置名**，`IsImageModel()` 只做字符串相等 | 3 个别名是虚假选择，传了会被拒 |
| 比例 | 7 档（含 3:2/2:3） | **5 档**（1:1/4:3/3:4/16:9/9:16），其余就近匹配 | 用户以为精确、实则近似 |
| `quality` | 结构化质量控制 | **只是拼进提示词的一句话** | 用户以为在控质量 |
| SSE 帧 | 兼容新旧两种 | ≥2.1 只发信封帧 | 旧格式是死代码 |

**第二层：值与上游绑定**——`config.mjs` 里的常量与 `upstream.mjs` 的 SSE 解析深度绑定 chatgpt2api 协议。

**建议**：定义 provider 接口，chatgpt2api 作为唯一实现先落地，**不要**现在就去接第二个上游：

```ts
// src/core/provider.ts —— 只声明能力与数据，不含展示
// 注：infoSections() 已按架构审查移除，展示归工具层
export interface ImageProvider {
  readonly id: string
  readonly capabilities: {
    models: readonly string[]        // 上游实际只有 1 个可配置名
    sizes: readonly string[]
    ratios: readonly string[]        // 只保留上游实际支持的 5 档
    resolutions: readonly string[]
    supportsAnimated: boolean        // 上游不支持动画，恒为 false
  }
  generate(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<ImageChunk>
  edit(req: EditRequest, signal?: AbortSignal): AsyncIterable<ImageChunk>
  probe(): Promise<{ ok: boolean; models?: string[]; detail?: string }>
}
```

**哪些值动态、哪些写死**（动态读取调研结论）：

| 参数 | 处置 | 理由 |
|---|---|---|
| `IMAGE_MODELS` | **`auto` 写死 + 探测 `/v1/models` 动态填充** | `auto` 是服务端关键字（`service/ai.go:345-346` 会替换成默认模型），其余别名会被上游拒绝 |
| `IMAGE_SIZES` / `RATIOS` / `RESOLUTIONS` / `SQUARE_SIZES` | 写死 | 上游是代码枚举，无端点 |
| 并发上限 / `n` 上限 / 请求体上限 | 写死 | 只在 admin 端点暴露，MCP 无权访问 |

判断原则：**写死会在上游变更时静默失效，动态会在上游不可达时硬失败。**
两者选一取决于该参数的变化频率与端点的存在与否，不能一律动态化。

## 六、实施顺序

按依赖排，每步都可独立验证：

1. **修正上游偏差**：模型列表（保留 `auto` + 探测填充，删掉 3 个虚假别名）、比例（7→5）、`quality` 语义
   —— 这一步独立于插件化，现在就能做，先做掉才不把虚假选择搬进新家
2. **平移 core**：`src/*.mjs` → `src/core/*.ts`，零 Cordis 依赖，68 项 selftest 全部保留通过
3. **`upstream` 支持外部 AbortSignal**：`AbortSignal.any` 合并 timeout；测 abort 生效
4. **`job.ts` 加进度回调与增量落盘**：`onImageSaved(file, group, index)` + `signal`；取消返回已完成列表
5. **`report.ts` 拆出 `formatPartialReport`**：支持 cancelled 标记
6. **插件骨架**：`index.ts` + `Config` + `cordis.patch.yml` + locale/icon，先 Host-only 跑通
7. **工具迁移**：`create_images` 改 `defineTool`，`info` 拼接通用段 + 能力段
8. **后台作业**：`JobKindMap` 合并 + `job-spec.ts` + 进度 + 取消
9. **图片回传**：逐张 `saveImage` + `ImageBlock`（宿主已有 `tool.call.images` slot 自动渲染，零 UI 代码）
10. **配置卡片**（可选）：凭据 + 输出目录 + 并发
11. **迁移与并存**：停 MCP 托管块，装 bundle；保留 `install.ps1` 一段时间做回退

第 2 步是最大工作量，也最安全——它不改任何行为，却把整个项目从 `.mjs` 变成可被宿主加载的 `core`。
第 1 步最快、收益最直接：修掉四个虚假能力声明。

## 七、风险清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| 插件加载失败导致生图工具消失 | 全部不可用 | 先并存（MCP + 插件），验证后再停 MCP |
| 热重载时作业跑一半 | 报告丢失，文件保留 | `ctx.effect` 清理 abort 在途；`ctx.jobs` 的 `disposeAll` 处理记录 |
| 闸门饥饿 | 其他 agent 等闸门 | 预期行为；可观测（`job_list`），不引入第二层配额 |
| `ImageBlock` 爆 context | 请求失败 | 限 4 张；文本路由自动降级占位符 |
| 附件超限 | 部分图无 attachmentId | 逐张 try/catch，文本摘要始终完整 |
| `engines.dsh` 不匹配 | 装不上 | 实测运行版本 `0.2.3-alpha.4`；必须写 `^0.2.3-alpha.4`，`^0.2.3` 会拒绝 prerelease |

## 八、已定的与待确认的

**已定**：

- **并发默认值 = 4**。不为轻请求的实测结果外推到重请求；上调的前置条件是按请求类型分池。
- **UI 卡片不做**。宿主已有 `tool.call.images` slot 自动渲染 `ImageBlock`，另做卡片是重复劳动。
- **`infoSections()` 不进 Provider 接口**。展示归工具层，避免类型泄漏进 core。

**待用户确认**：

- **是否保留 MCP 形态**：插件化后 MCP 版对非 DSH 场景（Claude Desktop、Cursor）仍有价值。
  建议保留 `src/core` 双入口：插件导入 core，MCP 也导入 core。代价是 `core` 必须永远零宿主依赖。
- **`ImageBlock` 张数上限 N 取几**：`maxImagesPerMessage` 的实际值未实测，
  暂定 4 并在实现时实测确认。
- **模型列表：改为探测，还是收窄到 1 个**：探测更灵活但要处理上游不可达；
  收窄到 1 个最简单但换模型需改代码。取决于是否打算让用户换上游模型。
