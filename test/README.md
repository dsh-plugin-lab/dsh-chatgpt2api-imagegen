# test/ — 测试手册

## 覆盖范围

| 文件 | 测试数 | 覆盖内容 |
|---|---|---|
| `size.test.ts` | 11 | 尺寸比例归一化 |
| `storage.test.ts` | 21 | 路径解析、魔数识别、参考图编码 |
| `report.test.ts` | 10 | Markdown 报告排版（含闸门标注） |
| `create-images.test.ts` | 12 | 参数校验与 render 路径处理 |

总计 54 项测试，全部离线可跑，不联网、不需要密钥。

## 运行方式

```bash
pnpm run test
```

## 测试约定

- **闸门释放**：`callUpstreamLimited` 的 `finally` 必须保证 `release()`。泄漏不报错，只静默降低吞吐。
- **HMR 安全**：`state.dispose()` 后闸门归零、在途 abort。同步调用的 controller 由 `registerAbort` 登记，HMR 时统一取消。
- **外部 `AbortSignal`**：与内部 timeout 用 `AbortSignal.any` 合并。
- **`src/core/` 零宿主依赖**：由 `pnpm run check:deps` 机检。

## 变更影响路由

| 改这里 | 必跑什么 |
|---|---|
| `src/core/size.ts` | `test/size.test.ts` |
| `src/core/storage.ts` | `test/storage.test.ts` |
| `src/core/report.ts` | `test/report.test.ts` |
| `src/tools/create-images.ts` | `test/create-images.test.ts` |
| 任意 core 文件 | `pnpm run check:deps` + 全量测试 |

## 特殊坑

- **闸门测试用假闸门**：`core/jobs.ts` 不持有闸门，测试时喂 `{ acquire: async () => {}, release: () => {} }`。
- **`create-images.test.ts` 不触上游**：直接构造 `CreateImagesOutput` 测 render，不跑真实 HTTP。
- **测试数量会漂移**：本文不记精确数字，以 `pnpm run test` 输出为准。
