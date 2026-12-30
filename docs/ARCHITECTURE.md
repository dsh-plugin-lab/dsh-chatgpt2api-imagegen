# dsh-chatgpt2api-imagegen 架构说明

> 实施已完成。本文是**唯一权威**设计文档；收敛过程与已否决方案见
> [.agents/notes/](../.agents/notes/)。
>
> 四份分工设计（模块结构 / 参数契约 / 文字归属 / 建仓流程）的结论已合并至此并实施完毕。

---

## 零、四份分工设计的裁决

| 分歧点 | 各执一词 | **裁决** | 依据 |
|---|---|---|---|
| `provider.ts` 抽不抽接口 | ARCHITECTURE 说抽，模块设计说 YAGNI | **不抽** | 只有一个上游，接口是猜的。等真接第二个再抽 |
| 顶层默认值参数留不留 | 我倾向留，参数设计说删 | **删** | 消除合并语义；DSH schema 不支持 `dependentRequired`，两套值会让校验无处安放 |
| `./icon` 导出 | dsh-doc 说要，6 个真实插件都没做 | **不导出**，用 `package.json` 的 `icon` 字段 | 宿主源码：`manifest icon` **or** `exported ./icon`，二选一。6 个插件一致用前者 |
| `environment` 名 | 我填了 `npm-publish`，组织仓要求 `release` | **`release`** | 5 个插件都用它 |
| 排版知识放哪 | 我倾向 `imagegen_info`，文字设计也认同 | **`imagegen_info`** | 按需查阅；进 system prompt 是每次请求的浪费 |
| `animated` 留不留 | 上游代码无动画逻辑 | **留** | 实测能出 11 帧 GIF（267 秒 / 302x505 / 793KB），提示词硬约束有效 |

---

## 一、依赖规则（可机检）

| # | 规则 | 机检方式 | 防的是什么 |
|---|---|---|---|
| 1 | `src/core/**` 不 import `@deepseek-ai/*` | `scripts/check-deps.mjs` | 保住测试离线可跑；HMR 不连带重载 core |
| 2 | `src/core/**` 不碰 `process.env/stderr/stdout/exit` | `scripts/check-deps.mjs` | MCP 遗产（stdout 归 JSON-RPC），插件形态下日志走宿主 |
| 3 | `src/core/**` 不 import `../state` / `../tools` / `../index` | `scripts/check-deps.mjs` | 反向依赖 |
| 4 | `src/tools/**` 无模块级可变状态 | 代码评审（ESLint 未配置该规则） | HMR 后新旧两代共用闸门 |
| 5 | `src/state.ts` 只被 `src/index.ts` import | 代码评审 | 状态泄漏到多层，dispose 时序失控 |

规则 1–3 由 [`scripts/check-deps.mjs`](../scripts/check-deps.mjs) 机检，`pnpm run check:deps` 调用。

**依赖方向**：

```
index.ts ──→ state.ts
    └────→ tools/*.ts ──→ core/*.ts ──→ core/config.ts
                       └→ tools/format-info.ts
```

---

## 二、参数设计（裁决后）

### 2.1 顶层从 12 个降到 3 个

**删掉 9 个顶层默认值参数**，保留 `jobs`、`concurrency`、`background`。理由：
- 合并语义（顶层默认 + 任务级覆盖）在 DSH 里无处校验：schema DSL 不支持 `dependentRequired`
- 两套同名字段让模型要读两遍才知道哪个生效
- `n: 4` 这种单任务小需求，写成 `{jobs:[{prompt:"…", n:4}]}` 只多几个字符

### 2.2 最终参数表

| 参数 | 类型 | 约束 | 描述要点 |
|---|---|---|---|
| `jobs` | array | 必填，1–8 组 | 一次调用跑多组，自动并发 |
| `concurrency` | integer | 1–6，默认 3 | 并发路数 |
| `background` | boolean | — | 任务多或耗时长时置 true，转后台作业；返回 jobId |
| `jobs[].prompt` | string | 必填，非空 | 画什么。写主体、风格、构图、光线 |
| `jobs[].images` | string[] | 最多 16 张（插件安全上限 `MAX_IMAGES`）；编码前按 `maxRequestBytes` 逐张预算校验 | 给了走图生图，不给走文生图。多图时第一张是被改的主体；上游 2.2.0 无张数硬限（>2 张只在 prepare 省略预检字段，附件仍全部发送）；重活建议 ≤2 张并降并发 |
| `jobs[].output` | string | 相对路径不许爬出根 | 带图片扩展名=文件，不带=文件夹 |
| `jobs[].n` | integer | **1–4**（上游硬限） | 这一组出几张 |
| `jobs[].animated` | boolean | — | 动画 GIF。帧数写进 prompt。尺寸由上游定 |
| `jobs[].ratio` | enum | **5 档**：1:1 / 4:3 / 3:4 / 16:9 / 9:16 | 横竖版用它，不要用 size |
| `jobs[].resolution` | enum | 1k / 2k / 4k | 历史参数：web 通道不改变像素（上游只按比例出图）；方形时保持 1:1；codex 通道下发对应 size |
| `jobs[].size` | enum | 只换算比例 | web 通道只按它就近落到 5 档比例，不保证精确像素、不会变形；codex 通道原样下发 size、忽略 ratio；选比例优先用 ratio |
| `jobs[].model` | string | `auto` + 上游配置模型 | 默认 `auto`，服务端自行决定 |

### 2.3 四处「值与上游绑定」必须标注

| 参数 | 上游事实 | 上游变了要改哪 |
|---|---|---|
| `ratio` | 上游只有 5 档（`service/ai.go:488-497`） | `config.ts` 的 `RATIOS` |
| `model` | 上游只有一个可配置名（`IMAGE_MODELS = ['auto']`），不存在需要探测的模型列表 | `config.ts` 的 `IMAGE_MODELS` |
| `n` | 上限 4（三处硬限） | 参数描述 + execute 校验 |
| `images` | 上游 2.2.0 无张数硬限（`prepare` 仅在 upload IDs >2 时省略预检字段，附件仍全部发送，`internal/upstream/prepare_test.go`）；插件自设安全上限 `MAX_IMAGES = 16`，并逐张按 `maxRequestBytes` 预算做编码前保护 | `config.ts` 的 `MAX_IMAGES` + 参数描述 + `maxRequestBytes` |

**上游 2.2.0 的像素不可控（web 通道）**：下发给上游的 `image_generation_settings` 只有
`aspect_ratio`（`internal/service/ai.go:549-557`）。`size` 只被换算成最近比例，
`resolution` 映射出的 size 在 web 路径被忽略。codex 路径相反：`size` 原样传给上游、忽略
`ratio`（`internal/service/ai.go:282-288`、`internal/upstream/codex_api.go:63-64`）。
本机账号池全是 web。描述与文档不得再写「精确像素」「非方形会变形」。

### 2.4 删除项

| 项 | 理由 |
|---|---|
| `quality` | 上游只把它拼进提示词一句话，不是质量控制 |
| `title` 字段 | DSH `ToolDefinition` 无此字段 |
| `ratio` 的 `3:2` / `2:3` | 上游不认，会被就近匹配成别的比例 |

### 2.5 校验分工

| 层 | 校验什么 |
|---|---|
| **schema** | 类型、枚举、必填 |
| **execute** | 数字范围（`n`、`concurrency`、`jobs` 组数）、路径安全、跨字段耦合、凭据就绪 |

上下限常量只有一处出处：[`src/core/config.ts`](../src/core/config.ts) 的
`MAX_JOBS` / `MAX_IMAGES` / `MAX_CONCURRENCY` / `DEFAULT_CONCURRENCY`。`n` 的 1–4 是上游事实、
参考图 16 张是插件安全上限，写在 `create-images.ts` 的 execute 里（DSH schema DSL 无
`maximum` / `maxItems`）。参考图在编码前逐张按 `maxRequestBytes` 预算校验：本地文件先 `stat`
估算、data:/http 按长度计，超限立即中止、不读后续文件；`callUpstream` 的整包 body 检查作兜底。

**必须有参数白名单**：DSH 的 schema 是开放的，未知键被静默丢弃（`dsh-zhihu-search` 踩过）。
`jobs[]` 的 `additionalProperties: false` 就是这个白名单。

### 2.6 插件配置（非工具参数）

工具参数面向模型，配置面向部署者。两者的命名空间不重叠 —— 模型看不见 `Config`。

| 字段 | 默认 | 说明 |
|---|---|---|
| `apiKeyRef` | `CHATGPT2API_API_KEY` | **凭据名，不是密钥**。从凭据库读，环境变量回落 |
| `baseUrl` | `http://127.0.0.1:3000/v1` | 上游地址 |
| `outputRoot` | `dshPath('data','imagegen','output')` | 图片落盘根 |
| `maxGlobalConcurrency` | `4` | 进程级在途上游请求上限 |
| `timeoutMs` | 10 分钟 | 单请求预算 |
| `maxRetries` | `2` | 最大重试次数 |
| `retryBaseMs` | `5000` | 重试退避基础间隔 |
| `maxReferenceBytes` | 30 MiB | 参考图字节上限 |
| `maxRequestBytes` | 48 MiB | 发往上游的 JSON body 字节上限（含参考图 base64，留余量给上游 50MB 硬限） |

默认值的唯一出处是 [`src/index.ts`](../src/index.ts) 的 `Config` schema。本表只说明字段职责，数值以源码为准。

**凭据解析顺序**：凭据域 → 进程环境。每次执行重新解析，改凭据不需要重启。

**`apiKeyRef` 而不是 `apiKey`**：这个字段的值是凭据库里的**名字**，不是密钥本身。
叫 `apiKey` 会诱导人往里填真密钥。

### 2.7 输出 schema

```ts
interface CreateImagesOutput {
  verdict: string                    // 一句话结论：「3/3 成功」
  results: Array<{
    index: number
    ok: boolean
    route: 'generate' | 'edit'
    files?: Array<{ path: string; width?: number; height?: number; bytes?: number; frames?: number; animated?: boolean; revisedPrompt?: string; sourceUrl?: string }>
    error?: string                   // 失败原因文本
    ms: number
  }>
  concurrency: number
  outputRoot: string
  elapsedMs: number
  jobId?: string                     // 后台模式下返回作业 id
}
```

**为什么结构化而非拼好的字符串**：`output.render` 消费它，后续工具还能复用。拼字符串等于把信息压成只能给人看的一坨。

### 2.8 后台作业的增量显示

**后台模式 + `job.append()`** 解决增量显示问题：

```
每张图落盘 → job.append("![img](path) #1-2 1024x1024 1.2MB")
             ↓
         宿主 registry 按 pumpPollMs（默认 150ms）轮询
             ↓
         用户在工具卡片里实时看到缩略图冒出来
```

这是 `ctx.jobs` 拉式源的附带收益。同步模式（1-2 张，几十秒）不需要增量显示；后台模式（多张，几分钟）才有意义。

**增量输出 vs 终态交付**：

| 内容 | 通道 | 理由 |
|---|---|---|
| 每张落盘后一行 | `job.append()` | 事件驱动，模型可边跑边用路径 |
| 最终 Markdown 报告 | `JobOutcome.result` | 一次性交付，不受 ring 截断 |
| `outputLimitBytes` | 32 KiB | 32 张图报告约 6.4KB，留足余量 |

---

## 三、文字分工（裁决后）

### 3.1 归属判据（已实施）

> **谁在什么时候需要它，就住在哪。**

| 阶段 | 需要什么 | 住哪 |
|---|---|---|
| 路由（决定调哪个工具） | 这工具干什么、什么时候用 | 工具 `description` |
| 填参（决定填什么值） | 每个参数的含义与约束 | 参数 `description` |
| 理解结果 | 本次发生了什么 | `output.render` 的返回 |
| 组织回复 | 图怎么排 | `imagegen_info` 的输出（按需查） |
| 用户查看 | 进度与文件细节 | `output.render` + 后台作业的 `job.append()` |
| 运维排查 | 启动状态 | `ctx.logger` |

### 3.2 五条路径的最终形态

| 路径 | 内容 | 状态 |
|---|---|---|
| **A 工具定义** | 2 个 description + 12 个参数描述 | ✅ 已实施 |
| **B 工具返回** | 结构化 output → `render` 出文本 | ✅ 已实施 |
| **C 后台作业** | `ctx.jobs` + `job.append()` 增量输出 | ✅ 已实施 |
| **D 插件元数据** | `locale/{en,zh}.json` | ✅ 已实施 |
| **E 日志** | 工具层职责，core 层零 process 依赖 | ✅ 已实施 |

**特殊**：`ANIMATED_DIRECTIVE` 不变——拼进提示词发给上游图片模型，本侧模型永远看不见。

### 3.3 工具 description 文案

见 [文字合同](../.agents/notes/2026-12-08-text-contract.md)。

---

## 四、状态与生命周期

| 状态 | 住哪 | 为什么 |
|---|---|---|
| 并发闸门（`inFlight` + 等待队列） | `state.ts`，以 `{acquire, release}` 接口注入 `core/jobs.ts` | 模块级状态在 HMR 后新旧两代共用会**静默**降低吞吐 |
| AbortController 表 | `state.ts` | 只登记同步调用的在途请求（`execute` 里 `registerAbort`），HMR 时 disposer 统一 abort。后台作业用自己的私有 controller（`job-definition.ts`），不在表内，靠 `job_kill` 或 jobs 服务销毁取消 |
| 单次调用的 AbortController | `execute` 函数内 | 生命周期 = 一次调用 |

**HMR 重载时**：disposer → `state.dispose()` → 先作废闸门并 `abort()` 全部已登记的在途 controller（同步调用），再 `reject()` 全部等待者（之后 `acquire()` 直接失败、`release()` 不再改动计数），闸门归零；新 `apply()` 建全新闸门。排队中的后台任务会以 `state disposed` 失败（同步调用因 controller 被 abort 收敛为 cancelled）；已在途的后台作业请求不随 HMR 中止，仍由 `job_kill` / `ctx.jobs` 销毁控制。已落盘文件保留。

**`core/jobs.ts` 不持有闸门**，接受 `gate` 参数。测试时喂假闸门，HMR 时闸门随 state 销毁重建，core 层无感知。

---

## 五、风险清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| 插件加载失败导致生图工具消失 | 全部不可用 | 迁移期与 MCP 并存验证后才停托管块；已完成的动作，复发时回退到 MCP |
| 热重载时作业跑一半 | 报告丢失，文件保留 | `ctx.effect` 清理 abort 在途（仅同步调用）；后台作业的私有 controller 不随 HMR abort，靠 `job_kill` / `ctx.jobs` 的 `disposeAll` 处理记录 |
| 闸门泄漏 | 吞吐静默下降，**不报错** | `callUpstreamLimited` 的 `finally` 保证 `release()`；`state.dispose()` 兜底 |
| 请求体超上游 50MB 硬限 | 上游 400 拒收，原因不可读 | 参考图编码前逐张按 `maxRequestBytes` 预算校验（本地文件先 `stat`，超限不读后续文件）；`callUpstream` 按实际 JSON body 字节兜底校验（默认 48 MiB），本地提前报明确错误 |
| 闸门饥饿 | 其他 agent 等闸门 | 预期行为；可观测（`job_list`），不引入第二层配额 |
| `engines.dsh` 不匹配 | 装不上 | 必须带 prerelease 后缀，与运行版本对齐；`^0.2.3` 会拒绝 prerelease；现行区间见 `package.json` 的 `engines.dsh` |
| `n > 4` 到 execute 才报 | 模型多一次往返 | 描述写明范围；execute 拦在上游调用之前，不触上游 |

---

## 六、已定

1. **顶层参数 `jobs` + `concurrency` + `background`** — 已实施。
2. **`n` 上限 4 只在 execute 拦** — DSH schema DSL 无 `maximum`，与 `dsh-zhihu-search` 同样处理。
   拦截发生在上游调用之前，不会让上游报错。
3. **后台阈值不给写死的数** — 耗时取决于上游队列与账号状态，我们无从预知。
   改成显式开关 `background`，由模型按「超过 4 张 / 带参考图 / 用户说不急」判断。
4. **MCP 形态保留** — `package.json` 的 `"./core"` export 指向 `src/core/index.ts`，`core/` 保持零宿主依赖。
