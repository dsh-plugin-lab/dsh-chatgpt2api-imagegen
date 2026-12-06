# src/core/ — 规则层

继承根规则，见 [../../AGENTS.md](../../AGENTS.md)。

core/ 特有约束：

- **零宿主依赖**：不得 import 任何 `@deepseek-ai/*` 包。这条由 `scripts/check-deps.mjs` 机检。
- **零 process 依赖**：不得 import `process`、`process.stderr`、`process.env`。日志是工具层职责。
- **零可变状态**：所有函数必须是纯函数或接受参数注入。状态由 `src/state.ts` 持有。
- **可被 MCP 形态复用**：core/ 不依赖 Cordis，未来如果有非 DSH 的 MCP 入口也能 import 这里。
- 不写「有什么文件 / 怎么改」，那是 [README.md](README.md) 的职责。
