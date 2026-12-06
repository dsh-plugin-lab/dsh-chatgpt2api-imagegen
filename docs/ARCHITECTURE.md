# dsh-imagegen 架构说明

> 设计已收敛，实施未开始。本文是**唯一权威**设计文档；收敛过程与已否决方案见
> [.agents/notes/](../.agents/notes/)。
>
> 四份分工设计（模块结构 / 参数契约 / 文字归属 / 建仓流程）的结论已合并至此，分歧处在此裁决。

---

## 零、四份分工设计的裁决

| 分歧点 | 各执一词 | **裁决** | 依据 |
|---|---|---|---|
| `provider.ts` 抽不抽接口 | ARCHITECTURE 说抽，模块设计说 YAGNI | **不抽** | 只有一个上游，接口是猜的。等真接第二个再抽 |
| 顶层默认值参数留不留 | 我倾向留，参数设计说删 | **删** | 消除合并语义；DSH schema 不支持 `dependentRequired`，两套值会让校验无处安放 |
| `./icon` 导出 | dsh-doc 说要，6 个真实插件都没做 | **不导出**，用 `package.json` 的 `icon` 字段 | 宿主源码：`manifest icon` **or** `exported ./icon`，二选一。6 个插件一致用前者 |
| `environment` 名 | 我填了 `npm-publish`，组织仓要求 `release` | **`release`** | 5 个插件都用它 |
| 排版知识放哪 | 我倾向 `imagegen_info`，文字设计也认同 | **`imagegen_info`** | 按需查阅；26 条约 780 字，进 system prompt 是每次请求的浪费 |
| `animated` 留不留 | 上游代码无动画逻辑 | **留** | 实测能出 11 帧 GIF（267 秒 / 302x505 / 793KB），提示词硬约束有效 |

---

## 一、源码结构（裁决后）

```
src/
├── index.ts              插件入口：apply(ctx, config)，唯一接触 Cordis 的文件
├── state.ts              闸门 + AbortController 表 + 探测缓存，全部由 ctx.effect() 管生命周期
├── config.ts             纯常量：比例白名单、魔数映射、动画指令。零 env 读取
├── types.ts              跨层共享类型
│
├── core/                 零 @deepseek-ai/* 依赖｜零 process.stderr｜可被 MCP 形态复用
│   ├── upstream.ts       SSE 解析 + 重试 + 探测。接受外部 AbortSignal
│   ├── jobs.ts           归一化 → 路由 → worker 池。闸门由外部注入，自己不留状态
│   ├── storage.ts        路径解析 / 独占落盘(wx) / 魔数识别 / 参考图编码
│   ├── size.ts           尺寸比例归一化（纯函数）
│   └── report.ts         Markdown 报告排版（纯函数）
│
└── tools/                工具层：宿主适配
    ├── format-info.ts    26 条排版知识 + columns()/displayWidth()（纯函数，只服务 info）
    ├── create-images.ts  imagegen_create：schema + execute + 同步/后台分支
    ├── info.ts           imagegen_info：通用段 + 能力段
    ├── job-definition.ts BatchResult → ctx.jobs 的 ImagegenJobDefinition
    ├── progress.ts       进度行格式化（纯函数）
    └── attach.ts         saveImage → ImageBlock（逐张 best-effort）
```

**为什么 `state.ts` 在根级不在 `core/`**：它管的是插件实例的生命周期，不是业务逻辑。放 `core/` 会强迫 `core/` 持有可变状态，破坏 HMR 安全。

**为什么 `provider.ts` 没有**：见裁决表。`upstream.ts` 直接就是上游面，导出 `probeModels()`。

**文件薄不薄不重要**：`progress.ts` 可能只有 20 行。保留它的理由是**依赖不同**（纯函数 vs `ctx.jobs` vs `ctx.attachments`），不是代码量。实现时若发现真没内容，合并即可。

---

## 二、依赖规则（可机检）

| # | 规则 | 机检方式 | 防的是什么 |
|---|---|---|---|
| 1 | `src/core/**` 不 import `@deepseek-ai/*` | grep 零匹配 | 保住 68 项 selftest 离线可跑；HMR 不连带重载 core |
| 2 | `src/core/**` 不 import `process` | grep 零匹配 | MCP 遗产（stdout 归 JSON-RPC），插件形态下日志走宿主 |
| 3 | `src/core/**` 不 import `../state` / `../tools` / `../index` | grep 零匹配 | 反向依赖 |
| 4 | `src/tools/**` 无模块级可变状态 | ESLint `no-restricted-syntax` 或独立脚本 | HMR 后新旧两代共用闸门 |
| 5 | `src/state.ts` 只被 `src/index.ts` import | grep | 状态泄漏到多层，dispose 时序失控 |

规则 1 由 `scripts/check-deps.mjs` 守（已写好）。

**依赖方向**：

```
index.ts ──→ state.ts
    └────→ tools/*.ts ──→ core/*.ts ──→ config.ts
                       └→ format-info.ts
```

---

## 三、参数设计（裁决后）

### 3.1 顶层从 12 个降到 2 个

**删掉 10 个顶层默认值参数**。理由：
- 合并语义（顶层默认 + 任务级覆盖）在 DSH 里无处校验：schema DSL 不支持 `dependentRequired`
- 两套同名字段让模型要读两遍才知道哪个生效
- `n: 4` 这种单任务小需求，写成 `{jobs:[{prompt:"…", n:4}]}` 只多几个字符

### 3.2 最终参数表

| 参数 | 类型 | 约束 | 描述要点 |
|---|---|---|---|
| `jobs` | array | 必填，1–8 组 | 一次调用跑多组，自动并发 |
| `jobs[].prompt` | string | 必填，非空 | 画什么。写主体、风格、构图、光线 |
| `jobs[].images` | string[] | **≤2 张**（上游 prepare 上限） | 给了走图生图，不给走文生图。多图时第一张是被改的主体 |
| `jobs[].output` | string | 相对路径不许爬出根 | 带图片扩展名=文件，不带=文件夹 |
| `jobs[].n` | integer | **1–4**（上游硬限） | 这一组出几张 |
| `jobs[].animated` | boolean | — | 动画 GIF。帧数写进 prompt。尺寸由上游定 |
| `jobs[].ratio` | enum | **5 档**：1:1 / 4:3 / 3:4 / 16:9 / 9:16 | 横竖版用它，不要用 size |
| `jobs[].resolution` | enum | 1k / 2k / 4k | 只对方形生效 |
| `jobs[].size` | enum | 精确像素 | 只有用户点名像素时用 |
| `jobs[].model` | enum | `auto` + 探测结果 | 默认 `auto`，服务端自行决定 |
| `concurrency` | integer | 1–6，默认 3 | 并发路数 |

### 3.3 三处「值与上游绑定」必须标注

| 参数 | 上游事实 | 上游变了要改哪 |
|---|---|---|
| `ratio` | 上游只有 5 档（`handler/ai.go:488-497`） | `config.ts` 的 `RATIOS` |
| `n` | 上限 4（三处硬限） | 参数描述 + execute 校验 |
| `images` | prepare 上限 2 个 upload id | 参数描述 |

### 3.4 删除项

| 项 | 理由 |
|---|---|
| `quality` | 上游只把它拼进提示词一句话，不是质量控制 |
| `title` 字段 | DSH `ToolDefinition` 无此字段 |
| `ratio` 的 `3:2` / `2:3` | 上游不认，会被就近匹配成别的比例 |

### 3.5 校验分工

| 层 | 校验什么 |
|---|---|
| **schema** | 类型、枚举、必填、`maxItems` |
| **execute** | 数字范围（`n` 1–4、`concurrency` 1–6）、路径安全、文件存在性、跨字段耦合、上游可达性 |

**必须有参数白名单**：DSH 的 schema 是开放的，未知键被静默丢弃（`dsh-zhihu-search` 踩过）。

### 3.6 插件配置（非工具参数）

工具参数面向模型，配置面向部署者。两者的命名空间不重叠 —— 模型看不见 `Config`。

| 字段 | 默认 | 说明 |
|---|---|---|
| `apiKeyRef` | `CHATGPT2API_API_KEY` | **凭据名，不是密钥**。`.role('credential-ref')` + `.volatile()` |
| `baseUrl` | `http://127.0.0.1:3000/v1` | 上游地址 |
| `outputRoot` | `dshPath('data', 'imagegen', 'output')` | 图片落盘根 |
| `maxGlobalConcurrency` | `4` | 进程级在途上游请求上限 |
| `timeoutMs` | `600000` | 单请求预算 |

**凭据为什么不写进 `cordis.patch.yml`**：写进去只会被启动期迁徙搬走，然后每次启动告警请你手删，
而那一行组合配置删不掉。密钥只能从插件配置卡片写入或环境变量提供。

**`apiKeyRef` 而不是 `apiKey`**：这个字段的值是凭据库里的**名字**，不是密钥本身。
叫 `apiKey` 会诱导人往里填真密钥。

### 3.7 输出 schema

```ts
interface CreateImagesOutput {
  verdict: string                    // 一句话结论：「3/3 成功」
  results: Array<{
    index: number
    ok: boolean
    route: 'generate' | 'edit'
    files?: Array<{ path: string; width: number; height: number; bytes: number; frames?: number }>
    error?: { kind: ErrorKind; message: string; detail?: string }
    ms: number
  }>
  concurrency: number
  outputRoot: string
  elapsedMs: number
  attachments?: Array<{ path: string; attachmentId: string }>  // 成功存进附件系统的项
}
```

**为什么结构化而非拼好的字符串**：`output.render` 消费它，`presentResult` 也消费它，后续工具还能复用。拼字符串等于把信息压成只能给人看的一坨。

### 3.8 后台作业的增量显示

当前 MCP 形态下，用户要等全部完成才看到图：

- `readImageSse` 收集所有 SSE 帧才返回 `items[]`
- `Promise.all` 等所有 job 完成
- 工具一次性返回纯文本报告

插件化后，**后台模式 + `job.append()`** 解决这个体验问题：

```
每张图落盘 → job.append("![img](path) #1-2 1024x1024 1.2MB")
             ↓
         宿主 registry 按 pumpPollMs（默认 150ms）轮询
             ↓
         用户在工具卡片里实时看到缩略图冒出来
```

这是 `ctx.jobs` 拉式源的附带收益——不是额外工作。同步模式（1-2 张，几十秒）不需要增量显示；后台模式（多张，几分钟）才有意义。

**增量输出 vs 终态交付**：

| 内容 | 通道 | 理由 |
|---|---|---|
| 每张落盘后一行 | `job.append()` | 事件驱动，模型可边跑边用路径 |
| 最终 Markdown 报告 | `JobOutcome.result` | 一次性交付，不受 ring 截断 |
| `outputLimitBytes` | 32 KiB | 32 张图报告约 6.4KB，留足余量 |

---

## 四、文字分工（裁决后）

### 4.1 归属判据

> **谁在什么时候需要它，就住在哪。**

| 阶段 | 需要什么 | 住哪 |
|---|---|---|
| 路由（决定调哪个工具） | 这工具干什么、什么时候用 | 工具 `description` |
| 填参（决定填什么值） | 每个参数的含义与约束 | 参数 `description` |
| 理解结果 | 本次发生了什么 | `output.render` 的返回 |
| 组织回复 | 图怎么排 | `imagegen_info` 的输出（按需查） |
| 用户查看 | 进度与文件细节 | `presentCall` / `presentResult` |
| 运维排查 | 启动状态 | `ctx.logger` |

### 4.2 五条路径的最终形态

| 路径 | 内容 | 变化 |
|---|---|---|
| **A 工具定义** | 2 个 description + 11 个参数描述 | 删 `quality`、删 10 个顶层参数、收窄 `ratio` |
| **B 工具返回** | 结构化 output → `render` 出文本 | 从拼字符串改为结构化 |
| **C UI 卡片** | `presentCall` / `presentResult` | **新增**（MCP 没有这能力） |
| **D 插件元数据** | `locale/{en,zh}.json` | **新增** |
| **E stderr** | `ctx.logger` | 从 3 行 stderr 改为宿主日志 |

**特殊**：`ANIMATED_DIRECTIVE` 不变——拼进提示词发给上游图片模型，本侧模型永远看不见。

### 4.3 两个工具的 description

四段骨架：`what` / `useWhen` / `boundary` / `cost`。

**工具名带域前缀 `imagegen_`**，对齐组织内其他插件（`harness_run`、`zhihu_search`、
`dsh_dump_config`）。裸名装进宿主后会与其他插件的工具混在一起，没有归属标识。
旧 MCP 时代叫 `create_images`，迁到插件形态是**唯一一次改名不破坏用户的时机**。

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

### 4.4 `imagegen_info` 输出结构

保持**纯文本**，但加 `== 标题 ==` 分段：

```
== 上游状态 ==
imagegen v1.3.0
upstream  ok  http://127.0.0.1:3000/v1
models    auto  gpt-image-2.6

== 参数速查 ==
...

== 输出位置 ==
...

== 展示规范 ==
图片独立成段    前后各留一个空行，否则会被并进文字段落或标题
...

== 排版模板 ==
T1 图文流    图最大、每张带文字时用，不用表格
...
```

**为什么不结构化成 JSON**：`imagegen_info` 的读者是模型的语言理解力，不是 `JSON.parse`。纯文本更省 token，模型对对齐表格的理解能力足够。

### 4.5 `presentCall` / `presentResult`

**都是纯函数，不能读时间或环境。**

| 函数 | 显示什么 | 不显示什么 |
|---|---|---|
| `presentCall` | 任务数、并发、每组的 prompt 摘要 + 模式标记 | 时间（纯函数读不到） |
| `presentResult` | 成功/总数、每张图的文件名与尺寸、失败原因、总耗时（从结果里取） | 缩略图（宿主 `tool.call.images` 自动渲染，重复显示是冗余） |

### 4.6 locale 文案

```json
// zh.json
{ "meta": { "title": "图片生成", "description": "批量生成或修改图片，支持文生图、图生图与动画 GIF，自动并发与重试" } }
```

```json
// en.json
{ "meta": { "title": "Image Generation", "description": "Batch generate or edit images with text-to-image, image-to-image, and animated GIF support" } }
```

### 4.7 错误文案 + `kind` 枚举

```ts
type ErrorKind = 'retryable' | 'permanent' | 'judgment' | 'internal'

interface ToolError {
  kind: ErrorKind
  message: string      // 一行摘要
  detail?: string      // 原始细节（HTTP 状态码等）
  retryable: boolean   // 模型据此决策
}
```

`kind` 给模型**推理**（这是什么错），`retryable` 给模型**决策**（该不该重试）。二者不等价——超时是 `judgment`，默认不可重试，但 message 会提示「慢不等于卡死」。

三条承载判断信息的文案必须保留：

| 文案 | 为什么重要 |
|---|---|
| 「图生图单张 2 到 6 分钟属正常，慢不等于卡死」 | 防止模型误判故障而重试 |
| 「N 张与参考图字节相同（上游回传原图），请丢弃重试」 | 检测上游静默失败 |
| 「上游本轮回的是静态图，重发一次通常就出动图」 | 动画任务的已知缺陷 |

---

## 五、状态与生命周期

| 状态 | 住哪 | 为什么 |
|---|---|---|
| 并发闸门（`inFlight` + 等待队列） | `state.ts`，以 `{acquire, release}` 接口注入 `core/jobs.ts` | 现在 `job.mjs` 的 `let inFlight = 0` 是模块级状态，HMR 后新旧两代共用会**静默**降低吞吐 |
| AbortController 表 | `state.ts` | 同步调用与后台作业共享同一张表 |
| 模型探测缓存 | `state.ts` | `/v1/models` 在插件生命周期内少变 |
| 单次调用的 AbortController | `execute` 函数内 | 生命周期 = 一次调用 |

**HMR 重载时**：disposer → `state.dispose()` → 等待队列全部 resolve 并带 `disposed` 标记、在途 `abort()`；新 `apply()` → 全新闸门（`inFlight=0`）。已落盘文件保留。

**`core/jobs.ts` 不持有闸门**，接受 `gate` 参数。测试时喂假闸门，HMR 时闸门随 state 销毁重建，core 层无感知。

---

## 六、现有模块迁移映射

| 现有 | 新位置 | 改动 |
|---|---|---|
| `index.mjs` (28) | `index.ts` | **重写**：stdio → `apply(ctx, config)` |
| `tools.mjs` (301) | 拆为 `tools/{create-images,info,display}.ts` | **重写**：`registerTools(server)` → `createXxxTool(deps)` |
| `job.mjs` (224) | `core/jobs.ts` | **小改**：删闸门（改注入）、加 `signal`、加 `onImageSaved` |
| `upstream.mjs` (245) | `core/upstream.ts` | **小改**：`AbortSignal.any`、`API_KEY`/`BASE_URL` 改参数、删旧帧形态 |
| `storage.mjs` (292) | `core/storage.ts` | **小改**：`OUTPUT_ROOT` 改参数 |
| `size.mjs` (59) | `core/size.ts` | **原样** |
| `report.mjs` (135) | `core/report.ts` | **小改**：加 `formatPartialReport` |
| `config.mjs` (153) | `config.ts` | **重写**：删 env 读取；`RATIOS` 7→5；`IMAGE_MODELS` → `auto` + 探测 |
| `setup.mjs` + `dsh-config.mjs` | **删** | bundle patch 接管 |

---

## 七、测试

现有 68 项 selftest + 19 项 integration，全部离线。

| 类别 | 处置 |
|---|---|
| `size` / `storage` / `report` 的纯函数测试（~38 项） | **原样保留**，只改 import 路径 |
| `config` 的常量校验（~5 项） | 保留 |
| `dsh-config` / 启动自检 / 凭据（~25 项） | **删** |
| integration 的 stdio 部分（~8 项） | **重写**为直接调 `execute` |
| integration 的批量与排版（~11 项） | 小改 |

**新增 4 项**：

| # | 测试 | 等级 |
|---|---|---|
| T1 | 取消后闸门释放（`finally` 确实跑到） | Critical |
| T2 | HMR 模拟：`dispose()` 后闸门归零、在途被 abort | Critical |
| T3 | 外部 `AbortSignal` 与内部 timeout 合并 | Major |
| T8 | `src/core/` 不 import `@deepseek-ai/*` | Major |

T1/T2 尤其重要：闸门泄漏**不报错**，只静默降低吞吐。

---

## 八、建仓

### 8.1 已修正

- `release.yml` 的 `environment`：`npm-publish` → **`release`**
- `package.json` 的 `exports`：删 `./icon`（用 `icon` 字段，宿主二选一）

### 8.2 待补

| 路径 | 来源 |
|---|---|
| `src/index.ts` | 新写 |
| `src/core/` | 从 imagegen-mcp 平移 |
| `src/tools/` | 新写 |
| `test/` | 从模板复制骨架 + 平移 |
| `.agents/notes/AGENTS.md` | 从模板复制 |

### 8.3 不该有（组织仓回退件）

`CONTRIBUTING.md` · `SECURITY.md` · `CODE_OF_CONDUCT.md` · `SUPPORT.md` ·
`PULL_REQUEST_TEMPLATE.md` · `.github/ISSUE_TEMPLATE/*` · `.github/release-drafter.yml`

实测：6 个真实插件仓都没有这些。建了会遮蔽组织统一版本。

### 8.4 平台侧设置（不是文件，需人工）

| 项 | 值 | 复查 |
|---|---|---|
| ruleset `protect-main` | 禁删 + 禁强推 + 必须 PR + `CI Success` | `gh api repos/dsh-plugin-lab/dsh-imagegen/rules/branches/main` |
| 私密漏洞报告 | 开 | `gh api .../private-vulnerability-reporting` |
| Dependabot 安全更新 | 开 | `gh api .../automated-security-fixes` |
| Discussions | 关 | `gh api ...` 的 `has_discussions` |
| Environment | `release` | GitHub Settings |
| npm Trusted Publisher | 包名 + 仓库 + workflow + environment 逐字一致 | npmjs.com |

### 8.5 git

独立仓（同现有 6 个），非工作区的一部分。默认分支 `main`。

---

## 九、实施顺序

前两步不碰宿主，可独立验证：

1. **平移 core**（最大工作量，零行为变更）：`src/*.mjs` → `src/core/*.ts`，跑通保留的 ~38 项测试
2. **`upstream` 支持外部 `AbortSignal`** + **`job` 接受注入闸门**
3. **修正上游偏差**：`RATIOS` 7→5、删 `quality`、模型改 `auto`+探测
4. **插件骨架**：`index.ts` + `Config` + `cordis.patch.yml` + locale/icon，Host-only 跑通
5. **工具迁移**：`imagegen_create` + `imagegen_info`
6. **后台作业**：`JobKindMap` 合并 + `job-definition.ts` + `progress.ts`
7. **图片回传**：`attach.ts`，逐张 `saveImage` + `ImageBlock`
8. **`presentCall` / `presentResult`**
9. **迁移与并存**：停 MCP 托管块，装 bundle

---

## 十、风险清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| 插件加载失败导致生图工具消失 | 全部不可用 | 先并存（MCP + 插件），验证后再停 MCP |
| 热重载时作业跑一半 | 报告丢失，文件保留 | `ctx.effect` 清理 abort 在途；`ctx.jobs` 的 `disposeAll` 处理记录 |
| 闸门泄漏 | 吞吐静默下降，**不报错** | `callUpstreamLimited` 的 `finally` 保证 `release()`；T1/T2 测试守着 |
| 闸门饥饿 | 其他 agent 等闸门 | 预期行为；可观测（`job_list`），不引入第二层配额 |
| `ImageBlock` 爆 context | 请求失败 | 限 N 张；文本路由自动降级占位符 |
| 附件超限 | 部分图无 attachmentId | 逐张 try/catch，文本摘要始终完整 |
| `engines.dsh` 不匹配 | 装不上 | 必须写 `^0.2.3-alpha.4`；`^0.2.3` 会拒绝 prerelease |
| `n > 4` 到 execute 才报 | 模型多一次往返 | 描述写明范围；execute 拦在上游调用之前，不触上游 |

---

## 十一、已定

1. **顶层参数只剩 `jobs` + `concurrency`** — 单任务变啰嗦，换 schema 清爽。
2. **`n` 上限 4 只在 execute 拦** — DSH schema DSL 无 `maximum`，与 `dsh-zhihu-search` 同样处理。
   拦截发生在上游调用之前，不会让上游报错。
3. **后台阈值不给写死的数** — 耗时取决于上游队列与账号状态，我们无从预知。
   改成显式开关 `background`，由模型按「超过 4 张 / 带参考图 / 用户说不急」判断。

**仍待定**（实施时确认）：

- **`maxImagesPerMessage` 的实际值** — 未实测，`ImageBlock` 张数上限暂定 4，实现时实测后定。
- **是否保留 MCP 形态** — `package.json` 已写 `"./core"` export，倾向保留。
  代价：`core/` 必须永远零宿主依赖。
