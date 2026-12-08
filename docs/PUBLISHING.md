# 发布流程

## 前置条件

1. **npm Trusted Publisher**：必须在 npm 后台配置 Trusted Publisher，绑定 GitHub Actions 的 OIDC
2. **GitHub Environment**：必须在仓库 Settings > Environments 创建 `release` 环境
3. **所有 CI 检查通过**：`pnpm run check` 必须全绿

## 发布步骤

### 1. 确认版本

```bash
# 查看当前版本
node -p "require('./package.json').version"

# 如果需要更新版本，修改 package.json 的 version 字段
# 遵循语义化版本：major.minor.patch
```

### 2. 创建 Release PR

```bash
# 确保在 main 分支
git checkout main
git pull

# 创建发布分支
git checkout -b release/v1.2.3

# 提交版本变更（如果有）
git add .
git commit -m "chore: release v1.2.3"
git push origin release/v1.2.3
```

创建 PR 到 main，等待 CI 通过。

### 3. 合并后打 Tag

PR 合并到 main 后：

```bash
git checkout main
git pull

# 打 tag
git tag v1.2.3
git push origin v1.2.3
```

### 4. 触发发布

Tag 推送后，GitHub Actions 会自动触发 `.github/workflows/release.yml`：

1. 运行 `check:release` 验证发布态不变量
2. 构建产物
3. 通过 OIDC 发布到 npm
4. 创建 GitHub Release

### 5. 验证发布

```bash
# 等待几分钟后，验证 npm 上的版本
npm view dsh-chatgpt2api-imagegen version

# 应该显示刚发布的版本号
```

## 常见问题

### Q: 发布失败，npm 报 404

**原因**：Trusted Publisher 配置不匹配，或 GitHub Environment 名称不是 `release`。

**解决**：
1. 检查 npm 后台的 Trusted Publisher 配置，确认 Organization 和 Repository 名称正确
2. 检查 `.github/workflows/release.yml` 的 `environment: release` 是否与 GitHub Environment 名称一致

### Q: 发布成功，但 `npm view` 看不到新版本

**原因**：npm 缓存延迟，通常需要 1-5 分钟。

**解决**：等待后重试，或清除本地 npm 缓存：

```bash
npm cache clean --force
npm view dsh-chatgpt2api-imagegen version
```

### Q: `check:release` 失败

**原因**：发布态不变量检查失败，通常是 `files` 字段遗漏、icon 缺失、locale 缺失等。

**解决**：根据错误提示修复，然后重新提交。

## 注意事项

- **不要在 main 分支直接修改版本号**：版本号变更应该通过 PR 合并
- **不要手动运行 `npm publish`**：必须通过 GitHub Actions 发布，确保使用 OIDC
- **发布前确保所有测试通过**：`pnpm run test` 必须全绿
- **发布后验证**：确认 npm 上的版本与 GitHub Release 一致
