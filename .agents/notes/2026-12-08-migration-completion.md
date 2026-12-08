# 依据：迁移完成记录（2026-12-08）

状态：生效

## 背景

从 `imagegen-mcp` 迁移到 `dsh-imagegen` 插件形态，历时两天完成。本文记录迁移结果与建仓过程，供后续维护者回溯。

## 结论

### 迁移映射（已完成）

| 原文件 | 新位置 | 主要改动 |
|---|---|---|
| `index.mjs` | `src/index.ts` | stdio → `apply(ctx, config)` |
| `tools.mjs` | `src/tools/{create-images,info,deps,format-info,job-definition}.ts` | `registerTools(server)` → `createXxxTool(deps)` |
| `job.mjs` | `src/core/jobs.ts` | 闸门改注入、加 `signal`、加 `onImageSaved` |
| `upstream.mjs` | `src/core/upstream.ts` | `API_KEY`/`BASE_URL` 改参数注入 |
| `storage.mjs` | `src/core/storage.ts` | `OUTPUT_ROOT` 改参数注入 |
| `size.mjs` | `src/core/size.ts` | 原样平移 |
| `report.mjs` | `src/core/report.ts` | 加 `formatReport` |
| `config.mjs` | `src/core/config.ts` | 删 env 读取；`RATIOS` 7→5；`IMAGE_MODELS` → `['auto']` |
| `setup.mjs` + `dsh-config.mjs` | — | 已删除，由插件 Config 接管 |

### 实施顺序（已完成）

1. ✅ **平移 core**：`src/*.mjs` → `src/core/*.ts`，保留的测试全部通过
2. ✅ **`upstream` 支持外部 `AbortSignal`** + **`job` 接受注入闸门**
3. ✅ **修正上游偏差**：`RATIOS` 5 档、删 `quality`、模型改 `auto`
4. ✅ **插件骨架**：`index.ts` + `Config` + `cordis.patch.yml` + locale/icon，Host-only 跑通
5. ✅ **工具迁移**：`imagegen_create` + `imagegen_info`
6. ✅ **后台作业**：`JobKindMap` 声明合并 + `job-definition.ts`，进度与增量输出合并在其中
7. ❌ ~~**图片回传**~~：已放弃。宿主只对 `read_image` 工具渲染图片画廊，`ImageBlock` 链路不通。输出改为纯文本（路径 + Markdown 引用）
8. ✅ **输出渲染**：使用 `output.render` 而非 `presentCall` / `presentResult`
9. ✅ **迁移与并存**：停 MCP 托管块，装 bundle

### 建仓（已完成）

`src/index.ts`、`src/state.ts`、`src/core/`、`src/tools/`、`test/`、`locale/`、
`cordis.patch.yml`、`scripts/check-deps.mjs`、`scripts/check-release.mjs` 均已就位，
`pnpm run check` 全绿。

### 已修正（建仓期）

- `release.yml` 的 `environment`：`npm-publish` → **`release`**
- `package.json` 的 `exports`：删 `./icon`（用 `icon` 字段，宿主二选一）

### 不该有（组织仓回退件）

`CONTRIBUTING.md` · `SECURITY.md` · `CODE_OF_CONDUCT.md` · `SUPPORT.md` ·
`PULL_REQUEST_TEMPLATE.md` · `.github/ISSUE_TEMPLATE/*` · `.github/release-drafter.yml`

实测：6 个真实插件仓都没有这些。建了会遮蔽组织统一版本。

### 平台侧设置（不是文件，需人工）

| 项 | 值 | 复查 |
|---|---|---|
| ruleset `protect-main` | 禁删 + 禁强推 + 必须 PR + `CI Success` | `gh api repos/dsh-plugin-lab/dsh-chatgpt2api-imagegen/rules/branches/main` |
| 私密漏洞报告 | 开 | `gh api .../private-vulnerability-reporting` |
| Dependabot 安全更新 | 开 | `gh api .../automated-security-fixes` |
| Discussions | 关 | `gh api ...` 的 `has_discussions` |
| Environment | `release` | GitHub Settings |
| npm Trusted Publisher | 包名 + 仓库 + workflow + environment 逐字一致 | npmjs.com |

### git

独立仓（同现有 6 个），非工作区的一部分。默认分支 `main`。

## 影响

迁移完成后，`imagegen-mcp` 仓库可归档。本仓成为唯一权威来源。
