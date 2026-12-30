# dsh-chatgpt2api-imagegen — 维护索引

## 全局规则

- 架构与不可破坏的约束 → [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 决策与依据 → [.agents/notes/](.agents/notes/)
- 发布流程 → [docs/PUBLISHING.md](docs/PUBLISHING.md)
- 组织级公约与判据 → [dsh-plugin-lab/.github](https://github.com/dsh-plugin-lab/.github)

## 常用命令

- `pnpm run check` — 提交前跑这个（typecheck + build + test + lint + format + check:deps + check:release）
- `pnpm run test` — vitest，离线可跑，不联网不需要密钥
- `pnpm run check:deps` — 校验 `src/core/` 没有 import 任何 `@deepseek-ai/*`
- `pnpm run check:release` — 发布态不变量（`files`、图标、locale、`engines.dsh` 非空且给出下限；不判承诺线覆盖）

检查选择：改源码 → `pnpm run check`；改文档 → 链接校验；改 `package.json` → 全套。

## 架构纪律

- **依赖单向**：`index.ts` → `tools/` → `core/`。禁止反向 import。
- **`src/core/` 零宿主依赖**：不得 import 任何 `@deepseek-ai/*`。这条由 `check:deps` 机检。
  core 层**抛出**带 code 的错误，**不记录**日志——日志是工具层职责。
- **模块顶层零可变状态**：所有状态在 `ctx.effect()` 内创建并由 disposer 释放。
  DSH 有 HMR，顶层状态会让新旧两代插件共用闸门与缓存。
- **闸门由 `state.ts` 持有、以参数注入 `core/jobs.ts`**：泄漏不报错，只静默降低吞吐。
  `callUpstreamLimited` 的 `finally` 必须保证 `release()`。

## 验证快照

- 测试结果以 `pnpm run test` 输出为准。
- CI 见 [.github/workflows/ci.yml](.github/workflows/ci.yml)（Actions 徽章见 README）。

## 待办

- [x] ~~平移 `imagegen-mcp/src/*.mjs` → `src/core/*.ts`~~ — 已完成，见 [迁移完成记录](.agents/notes/2026-12-08-migration-completion.md)
- [x] ~~`upstream` 支持外部 `AbortSignal`~~ — 已完成
- [x] ~~`job` 接受注入闸门 + 进度回调 + 增量落盘~~ — 已完成
- [x] ~~插件骨架跑通（Host-only）~~ — 已完成
- [x] ~~后台作业接入 `ctx.jobs`~~ — 已完成
- [x] ~~图片回传接入 `ctx.attachments`~~ -- 已放弃。宿主 `image-card-model.ts` 只对 `read_image` 工具渲染图片画廊，其它工具的 `ImageBlock` 走通用卡片，链路不通。
- [x] ~~实测 `maxImagesPerMessage`，定 `ImageBlock` 张数上限~~ -- 随上条一并放弃。

## 活跃坑

- **`engines.dsh` 必须带 prerelease 后缀**：prerelease 只有显式写进区间才会匹配（如 `^0.3.0` 拒绝 `0.3.0-rc.1`）；现行区间以 `package.json` 的 `engines.dsh` 为准。
- **`ctx.jobs` 的 `JobKindMap` 用声明合并扩展**：类型从 `@deepseek-ai/dsh-jobs/view` 取，不是主入口。
- **`cordis` 的 prerelease 要写进区间**：`^4.1.0` 不匹配 prerelease；peer 声明旧族与新族的并集，dev 钉到本仓验证的那条线。现行区间以 `package.json` 为准。
- **参考图安全上限 16 张（插件自设，非上游限制）**：上游 2.2.0 对张数无硬限，`prepare` 在 upload IDs >2 时只省略 `prepare_image_upload_ids` 预检字段（`prepareMaxUploadIDs = 2`），正式消息仍带全部附件（`internal/upstream/prepare_test.go`、CHANGELOG 2.1.0）。插件在 `src/core/config.ts` 的 `MAX_IMAGES` 与 execute 同步校验（DSH schema DSL 无 `maxItems`）；参考图逐张顺序处理，编码前按 `maxRequestBytes` 预算校验：本地文件先 `stat` 估算、data:/http 按长度计，超限立即中止、不再读后续文件。>2 张大图仍建议降并发。
- **`n` 上限 4**：上游 Go 代码字面量（三处硬限），不在配置文件，无法动态获取。
- **比例只有 5 档**：1:1 / 4:3 / 3:4 / 16:9 / 9:16；`3:2` / `2:3` 会被就近匹配成别的比例。
- **像素不由插件控制（web 通道）**：上游 2.2.0 的 web 路径只认 `aspect_ratio`（`internal/service/ai.go:549-557`）；`size` 只被换算成最近 5 档比例，不保证精确像素、也不会变形；`resolution` 对 web 路径零影响。codex 路径相反：把 `size` 原样传给上游、忽略 `ratio`（`internal/service/ai.go:282-288`、`internal/upstream/codex_api.go:63-64`）。本机账号池全是 web。描述/文档不得再写「精确像素」「非方形会变形」。
- **请求体 ≤50MB**：上游 `max_upload_mb: 50`，base64 会膨胀约 1.33 倍。插件发上游前按实际 JSON body 字节校验 `maxRequestBytes`（默认 48 MiB），改它别超过上游 50MB。
- **`.ps1` 必须是 UTF-8 with BOM**：PowerShell 5.1 按 GBK 解码会语法错。
- **文本文件统一 UTF-8 无 BOM、LF**。

## 文档地图

| 文档 | 内容 |
| --- | --- |
| [README.md](README.md) | 对外门面：能力、安装、配置 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 不变设计：依赖规则、参数契约、文字分工、状态生命周期、风险 |
| [docs/PUBLISHING.md](docs/PUBLISHING.md) | 发布前提与验证步骤 |
| [test/README.md](test/README.md) | 测试覆盖范围、运行方式、变更影响路由 |
| [src/core/README.md](src/core/README.md) | core 层文件索引、依赖方向、变更影响路由 |
| [.agents/notes/](.agents/notes/) | 决策与依据；含命名决策、迁移完成记录、文字合同、上游证据链 |

**本仓不建**：`CONTRIBUTING.md`、`SECURITY.md`、`CODE_OF_CONDUCT.md`、`SUPPORT.md`、
`PULL_REQUEST_TEMPLATE.md`、`.github/ISSUE_TEMPLATE/*`、`.github/release-drafter.yml`。
它们由组织仓 `.github` 回退，建了会遮蔽统一版本。
