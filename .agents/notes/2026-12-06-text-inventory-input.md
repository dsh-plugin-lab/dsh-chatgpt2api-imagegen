# 依据：模型可见文字的清点（2026-12-06）

状态：已归档——结论并入 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) 第四节。

> 历史输入，已被终稿取代（文字合同见 [2026-12-08-text-contract.md](2026-12-08-text-contract.md)）。

> 注意：本文写于图片回传功能放弃之前。文中关于 `ImageBlock` 自动渲染、`tool.call.images` slot 的描述已不再反映当前实现。图片回传已放弃，原因：宿主只对 `read_image` 工具渲染图片画廊。当前输出形态为纯文本（路径 + Markdown 引用）。

## 本文的用途

清点 `imagegen-mcp` 里每一处会到达模型视野的文字，判断插件化后的去向。
逐项清单与上游偏差证据留在这里，终稿只留规则。

## 一、五条路径

| 路径 | 谁看 | 现在是什么 | 插件后 |
|---|---|---|---|
| **A 工具定义** | 模型（system prompt 里的工具清单） | `title` + `description` + 21 个参数 `.describe()` | `defineTool` 的 description + schema description |
| **B 工具返回** | 模型（tool result） | `formatReport()` 拼字符串；`info` 拼长文本 | `output.render()` 返回 `ContentBlock[]` |
| **C UI 卡片** | 用户 | **MCP 没有这个能力** | `presentCall` / `presentResult`，新增 |
| **D 插件元数据** | 用户 | **MCP 没有这个能力** | `locale/*.json`，新增 |
| **E stderr** | 运维（终端） | `[imagegen-mcp] ready; ...` | `ctx.logger`，主机日志 |

另有一条**不到达本侧模型**的特殊文字：`ANIMATED_DIRECTIVE` 拼进用户提示词发给上游图片模型，本侧模型看不见。**这条永久不变。**

---

## 二、A 路径：工具定义层（21 个参数描述）

### 保留，但要清理

| 参数 | 现在的描述 | 问题 | 处置 |
|---|---|---|---|
| `prompt` | 写主体、风格、构图、光线 | 清楚 | 保留 |
| `images` | 参考图路径，最多 16 张…多图时第一张是被改的主体 | **16 张与上游实际不符**（上游 prepare 上限 2） | 改数字 |
| `output` | 带扩展名当文件，不带当文件夹 | 清楚，双义规则写得准 | 保留 |
| `n` | 这一组出几张，默认 1 | 未提上限 | 补「最多 4」（上游硬限） |
| `animated` | 35 字，含帧数、耗时、5% 拒绝率 | **信息过载**，且上游不支持动画 | **删（见 §五）** |
| `ratio` | 画面比例，默认 1:1。不要用 size | 清楚 | 保留，收窄枚举 |
| `resolution` | 只对方形生效 | 清楚 | 保留 |
| `size` | 只有用户点名像素时用，非方形会变形 | 清楚 | 保留 |
| `quality` | 上游无差异，一般不用传 | **诚实但无用**——既然没差异，就别让模型选 | **删（见 §五）** |
| `model` | 四个名字在上游同一个 auto 路由 | **虚假选择**（上游只认 1 个 + `auto`） | 改为 `auto` + 探测 |
| 顶层 8 个「默认值传播」参数 | 所有任务的默认 X | 与任务级重复，占大量 schema 空间 | **合并到 `jobs[]`** |

**顶层参数合并的理由**：`jobs[]` 里的字段已能表达全部语义，顶层的 8 个 `default*` 只是少写几个字。代价是 schema 体积翻倍、模型要读两遍才知道哪个生效。删掉后 `jobs` 成为唯一入口，`prompt` 简写可留给最常见的单任务场景。

### `title` 字段没有归宿

MCP 的 `title` 在 DSH 的 `ToolDefinition` 里**不存在**。两个选项：并入 description 首句，或直接丢弃（description 本身已说明用途）。倾向丢弃——`title` 是 UI 用的，模型看不到，而 DSH 的 UI 走 `presentCall`。

---

## 三、B 路径：工具返回

### B1. `create_images` 的报告（`formatReport`，63 行）

现在的输出是三段拼接：

```
3/3 ok  59.3s  concurrency=3  model=gpt-image-2.6
out  D:/.../output/live

#  type  status  time   size       file
1  gen   ok      57.1s  1254x1254  live/青柑橘.png
...

markdown:
![青柑橘](<.../青柑橘.png>)

paths:
  D:/.../青柑橘.png  (1254x1254, 1.2MB)
```

**插件后**：`formatReport` 基本原样搬到 `output.render()`。它本来就是纯函数，迁移成本最低。

但有一处**必须改**：Markdown 引用段在插件形态下是多余的。宿主会自动渲染 `ImageBlock` 缩略图（`tool.call.images` slot），模型不再需要自己贴 `![]()` 才能让用户看到图。

| 段 | 去留 | 理由 |
|---|---|---|
| 汇总行 | 留 | 一眼看成功率与耗时 |
| `out` 目录行 | 留 | 模型要知道文件在哪 |
| 任务表格 | 留 | 逐项状态 |
| `markdown:` 段 | **删** | 宿主自动渲染缩略图，模型不必再贴一遍 |
| `paths:` 段 | 留 | 完整路径 + 尺寸 + 字节数，用户可能要原始文件 |

删掉 `markdown:` 段是这次改造里**最直接的用户收益**：少一段模型要复述的文字，图直接出现在卡片里。

### B2. `info` 工具（60 行输出，17 个段落）

这是最需要决策的一处。17 段分成三类：

| 类型 | 段落 | 归宿 |
|---|---|---|
| **上游状态**（会变） | 版本、upstream ok/不可达、backend、models 探测结果 | 留在 `info` |
| **能力枚举**（稳定） | ratio / resolution / size 枚举、透明底说明 | 留在 `info`，但**按上游实际收窄** |
| **纯排版知识**（与生图无关） | `DISPLAY_RULES`（10 条）、`DISPLAY_TEMPLATES`（T1-T5）、`DISPLAY_PICK`（2 条）、`OUTPUT`（11 条） | **见下** |
| **调用示例** | `EXAMPLES`（9 条）、`PARAMS`（11 条） | 留在 `info` |

**关键发现**：`DISPLAY_RULES` + `DISPLAY_TEMPLATES` + `DISPLAY_PICK` 合计 **26 条排版知识**，全部与"生图"无关——它们讲的是"Markdown 里怎么排图片才不被渲染破坏"。

这 26 条有两个归宿，取决于一件事实：**它们只对 DSH Web GUI 成立，还是对所有 Markdown 渲染器成立？**

- 如果只对 DSH 成立（比如"一格只放一个元素"是 DSH 的渲染限制）→ 应该进 `ctx.systemPrompt.section()`，让模型在**生成最终回复时自动遵守**，不必每次调 `info`
- 如果对所有渲染器成立（纯 Markdown 通用规则）→ 留在 `info`，按需查阅

我倾向后者（这些规则看起来是通用 Markdown 限制），所以**留在 `info`**。但要标注：如果实测发现 DSH 有特殊限制，就把那部分提升到 system prompt。

---

## 四、错误文案（17 处）

全部保留，但形态变化：从"拼进表格字符串"变成"结构化 error 字段 → `output.render` 渲染"。

值得单独说三条，因为它们承载了**非错误的判断信息**：

| 文案 | 现在的位置 | 为什么重要 |
|---|---|---|
| 「图生图单张 2 到 6 分钟属正常，慢不等于卡死」 | 超时错误里 | 防止模型误判为故障而重试 |
| 「N 张与参考图字节相同（上游回传原图），请丢弃重试」 | note 段 | 检测上游静默失败 |
| 「上游本轮回的是静态图，重发一次通常就出动图」 | note 段 | 动画任务的已知缺陷 |

后两条依赖动画功能，如果按 §五 删掉动画，第二条和第三条一并消失。

---

## 五、可以丢弃的部分

| 项 | 理由 |
|---|---|
| **`quality` 参数** | 上游只把 quality 拼进提示词当一句话，不是真正质量控制。诚实标注"无差异"不如直接删 |
| **`title` 字段** | DSH 的 ToolDefinition 无此字段 |
| **`setup.mjs` / `dsh-config.mjs` 全部文字** | bundle patch 接管安装 |
| **托管块标记 `# >>> imagegen-mcp`** | 同上 |

## 六、保留的部分

| 项 | 理由 |
|---|---|
| **`animated` 参数** | 实测上游能通过提示词生成 GIF（11 帧，267 秒，302x505，793KB）。不是靠运气，是上游理解动画需求 |
| **顶层 8 个默认值参数** | 虽然与 `jobs[]` 重复，但单任务场景下少写很多字，值得保留 |
| **`markdown:` 输出段** | 宿主自动渲染缩略图（工具卡片里看）+ Markdown 引用（模型贴进回复里看），两种方式都有用 |

---

## 六、必须新增的

| 项 | 内容 | 为什么现在没有 |
|---|---|---|
| `presentCall` | 待执行卡片：`生成图片：<prompt 摘要>` | MCP 无 UI |
| `presentResult` | 完成卡片：`已生成 N 张` / `生成失败` | MCP 无 UI |
| `locale/{en,zh}.json` | Plugin Manager 里的标题与描述 | MCP 无此页面 |
| `icon.svg` | 插件图标 | 同上 |
| 后台作业的进度行 | `[3/8] ✓5 ✗1 — next: group 4` | MCP 无作业系统 |

**注意**：`presentCall` / `presentResult` 必须是纯函数，不能读 `Date.now()` 或环境变量（`dsh-zhihu-search` 的 `present/AGENTS.md` 有这条纪律）。

---

## 七、汇总表

| 文字类别 | 数量 | 去向 | 工作量 |
|---|---|---|---|
| 工具 description | 2 | 直接搬 | 低 |
| 参数 description | 21 | 搬，其中 3 个改数字/枚举 | 低 |
| 报告文本 | 63 行 | 搬，删 `markdown:` 段 | 低 |
| `info` 输出 | 17 段 | 搬，按上游收窄枚举 | 中 |
| 错误文案 | 17 处 | 结构化 | 中 |
| UI 卡片 | 0 | 新写 2 个纯函数 | 新写 |
| 插件元数据 | 0 | 新写 locale + icon | 新写 |
| stderr 日志 | 3 行 | 改 `ctx.logger` | 低 |
| 安装期文字 | 全部 | **删** | 删 |
| `ANIMATED_DIRECTIVE` | 1 | **不变**（发给上游，本侧不可见） | 无 |

---

## 八、待拍板

1. **动画 GIF 删不删** — 上游无此能力，现有实现靠提示词碰运气
2. **`quality` 删不删** — 上游只当一句话拼进提示词
3. **顶层 8 个默认值参数删不删** — 与 `jobs[]` 重复，删了 schema 更清爽但模型要多写一点
4. **26 条排版知识留在 `info` 还是提到 system prompt** — 取决于它们是 DSH 特有还是通用 Markdown 规则
