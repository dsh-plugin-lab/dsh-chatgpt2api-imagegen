# core/ — 核心逻辑

零宿主依赖，可离线单测，可复用到非 DSH 场景。规则见 [AGENTS.md](AGENTS.md)。

## 文件

| 文件 | 职责 | 关键导出 | 被谁依赖 |
|---|---|---|---|
| `config.ts` | 纯常量 + `Gate` 接口 | `RATIOS` `RESOLUTIONS` `SQUARE_SIZES` `IMAGE_SIZES` `IMAGE_MIME_BY_EXT` `ANIMATED_DIRECTIVE` `UPSTREAM` `DEFAULT_MODEL` `DEFAULT_CONCURRENCY` `MAX_CONCURRENCY` `MAX_JOBS` `MAX_IMAGES` `Gate` | 全部 core 文件、`tools/` |
| `size.ts` | 尺寸与比例归一化 | `resolveSize` `withAnimated` | `jobs.ts` |
| `storage.ts` | 落盘、路径解析、魔数识别、参考图编码 | `extFromBuffer` `imageSize` `countGifFrames` `sanitizeName` `resolveOutput` `writeUnique` `saveResultItems` `toImageReference` `referenceHash` `sha256Of` | `jobs.ts` |
| `report.ts` | Markdown 报告排版 | `formatReport` | `jobs.ts` 的调用方、`tools/job-definition.ts` |
| `jobs.ts` | 任务归一化、路由、并发池 | `runJobs` `BatchResult` `JobResult` `NormalizedJob` `RunJobsOptions` | `tools/create-images.ts`、`tools/job-definition.ts` |
| `upstream.ts` | SSE 解析、HTTP 重试 | `callUpstream` `describeHttpError` `CallUpstreamOptions` | `jobs.ts` |

## 依赖方向

```
tools/ ──→ jobs.ts ──→ upstream.ts
                    ├─→ storage.ts
                    └─→ size.ts
          report.ts（纯函数，谁都能用）
          config.ts（叶子，谁都能用）
```

反向 import 会被 `scripts/check-deps.mjs` 拒绝。

## 变更影响路由

| 改这里 | 要同步什么 | 必跑什么 |
|---|---|---|
| `config.ts` 的 `RATIOS` | 上游 `internal/service/ai.go` 的比例枚举、`tools/format-info.ts` 的 PARAMS 文案 | `test/size.test.ts` |
| `config.ts` 的 `MAX_CONCURRENCY` / `MAX_JOBS` | `tools/create-images.ts` 的 execute 校验与参数描述 | `test/create-images.test.ts` |
| `storage.ts` 的 `resolveOutput` | `tools/format-info.ts` 的 OUTPUT 段 | `test/storage.test.ts` |
| `report.ts` 的表格/路径处理 | 报告是模型可见文本，改动会影响渲染 | `test/report.test.ts` |
| `upstream.ts` 的 SSE 解析 | 上游帧格式变化时；`ANIMATED_DIRECTIVE` 与 `referenceHash` 的语义 | 全量 `pnpm test` |
| `jobs.ts` 的并发语义 | 闸门由 `src/state.ts` 注入，改这里要看 `RunJobsOptions.gate` 契约 | `pnpm test` + `check:deps` |

## 已知约束

- **`Gate` 接口住在 `config.ts`**：`jobs.ts` 需要它，但 core 不能反向依赖 `src/state.ts`。
- **上游实际返回 WebP**，不是 PNG。`extFromBuffer` 按字节魔数定后缀，别改成信任上游声称的格式。
- **`n ≤ 4`** 是上游硬限，在这里和 `tools/create-images.ts` 两处体现；参考图上游无张数硬限（2.2.0 只是 >2 时省略 prepare 预检字段），但插件自设安全上限 `MAX_IMAGES = 16` 并在编码前按 `maxRequestBytes` 逐张预算校验（不先全量读入）。
