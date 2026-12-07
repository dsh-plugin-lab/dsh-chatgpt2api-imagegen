# 决策：插件命名统一与工具名加域前缀（2026-12-06）

状态：生效

## 问题

仓库初建时命名是从旧 MCP 项目直接搬来的，存在三类问题：

- **工具名无域前缀**：`create_images` / `info` 装进宿主后与其他插件的工具混在一起，没有归属标识。
  组织内其他四个插件全部带前缀：`harness_run`、`zhihu_search`、`dsh_dump_config`、`ds_balance`。
- **两处名字与职责不符**：`publish.ts` 与 `docs/PUBLISHING.md`（发 npm）撞名；
  `display.ts` 太泛，说不清 display 什么。
- **一处类型名跨包冲突**：`tools/job-spec.ts` 导出的 `JobSpec` 与宿主 `ctx.jobs` 的 `JobSpec` 同名。

## 决策

**工具名加域前缀 `imagegen_`**：

| 旧 | 新 |
|---|---|
| `create_images` | `imagegen_create` |
| `info` | `imagegen_info` |

取 `imagegen_create` 而非 `imagegen_create_images`：对齐 `harness_run` 的简洁风格。
工具名每次调用都进上下文，短即省 token；`create` 本身已够清楚。

**文件重命名**：

| 旧 | 新 | 理由 |
|---|---|---|
| `tools/publish.ts` | ~~`tools/attach.ts`~~ | 与 `docs/PUBLISHING.md` 解耦；实际动作是存附件。该文件后因图片回传链路放弃而整体删除。 |
| `tools/display.ts` | `tools/format-info.ts` | 它只服务 `imagegen_info` 的输出格式 |
| `tools/job-spec.ts` | `tools/job-definition.ts` | 类型改名 `ImagegenJobDefinition`，避开宿主 `JobSpec` |
| `core/job.ts` | `core/jobs.ts` | 管的是「一批任务」，复数更准；对齐 `dsh-harness-dispatcher` |

**配置字段 `apiKeyRef` 补进设计文档**：它是凭据名不是密钥，叫 `apiKey` 会诱导填真密钥。

## 替代方案（强制）

- **保持 `create_images` 不改**：可行，但插件化是最后一次改名不破坏用户的机会。
  以后再改就要同时保留旧名兼容，成本更高。
- **改用 `imagegen_create_images`**：更明确，但每次调用多两个词进上下文。
  `dsh_dump_config` 用过这种长形态，但它只有 8 个工具、调用频率低；生图是高频工具。
- **工具名用 `image_` 前缀**：`image_create` / `image_info`。短，但与包名 `dsh-imagegen`
  不同源，读者要在两个名字间转换。
- **只改文件不改工具名**：解决了内部一致性问题，但没解决「装进宿主后无归属标识」这个真问题。

## 影响

- 工具名是对外契约，改名后旧 MCP 时代的调用方无法直接迁移。本项目尚未发布，无外部调用方。
- `icon.svg` 已按组织规范重制（v5 品红，`#4D6BFE` 主色 + `#D93A85` 点缀），
  36×36、透明底、紧轴 21 单位、四边 7.5/7.93 边距、无全幅矩形。
- 配置字段新增一节（ARCHITECTURE §3.6），此前设计文档完全没提凭据怎么传。
