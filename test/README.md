# test/ — 测试手册

## 覆盖范围

| 文件 | 覆盖内容 |
|---|---|
| `size.test.ts` | 尺寸比例归一化 |
| `storage.test.ts` | 路径解析、魔数识别、参考图编码 |
| `report.test.ts` | Markdown 报告排版（含闸门标注） |
| `create-images.test.ts` | 参数校验与 render 路径处理 |
| `upstream.test.ts` | 请求体字节上限、SSE 解析、重试、超时/取消、baseUrl 规范化、缺 Key 文案 |
| `jobs.test.ts` | >2 张参考图路由与请求体、编码前预算早停（不读后续文件）、revisedPrompt/sourceUrl 透传 |
| `state.test.ts` | 闸门并发上限、release 不为负、dispose 后不放行、在途 controller 取消 |
| `config.test.ts` | Config 数值下限 |
| `wiring.test.ts` | 真实 Cordis 接线：background → jobs.start / 缺 jobs 拒绝、run() 进度与取消、凭据 trim |

全部离线可跑，不联网、不需要密钥。

## 运行方式

```bash
pnpm run test
```

## 测试约定

- **闸门释放**：`callUpstreamLimited` 的 `finally` 必须保证 `release()`（`state.test.ts` 钉住 release 不为负、dispose 后不放行）。
- **HMR 安全**：`state.dispose()` 后闸门作废、在途 abort、等待者被拒绝（`state.test.ts`）。同步调用的 controller 由 `registerAbort` 登记，HMR 时统一取消。
- **外部 `AbortSignal`**：与内部 timeout 用 `AbortSignal.any` 合并（`upstream.test.ts` 钉住外部取消优先于超时）。
- **`src/core/` 零宿主依赖**：由 `pnpm run check:deps` 机检。

## 变更影响路由

| 改这里 | 必跑什么 |
|---|---|
| `src/core/size.ts` | `test/size.test.ts` |
| `src/core/storage.ts` | `test/storage.test.ts` |
| `src/core/upstream.ts` | `test/upstream.test.ts` |
| `src/core/report.ts` | `test/report.test.ts` |
| `src/state.ts` | `test/state.test.ts` |
| `src/index.ts` / `src/tools/job-definition.ts` | `test/wiring.test.ts` + `test/config.test.ts` |
| `src/tools/create-images.ts` | `test/create-images.test.ts` |
| 任意 core 文件 | `pnpm run check:deps` + 全量测试 |

## 特殊坑

- **闸门测试用假闸门**：`core/jobs.ts` 不持有闸门，测试时喂 `{ acquire: async () => {}, release: () => {} }`。
- **`create-images.test.ts` 不触上游**：直接构造 `CreateImagesOutput` 测 render，不跑真实 HTTP。
- **测试数量会漂移**：本文不记精确数字，以 `pnpm run test` 输出为准。
