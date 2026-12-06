#!/usr/bin/env node

/**
 * 检查 src/core/ 目录下的代码是否导入了 @deepseek-ai/* 包或 process。
 *
 * 架构约束：core 层必须零宿主依赖，不能导入任何 @deepseek-ai/* 包，
 * 也不能读 process.env / 写 process.stderr。这是为了保持核心逻辑的独立性，
 * 便于单元测试，未来可以复用到非 DSH 场景。
 *
 * 路径按脚本自身位置解析，不依赖 cwd。
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const CORE_DIR = join(REPO_ROOT, 'src', 'core');

/** 禁止出现在 core/ 里的模式。 */
const FORBIDDEN = [
  { pattern: /from\s+['"]@deepseek-ai\//, why: 'core 层不能导入 @deepseek-ai/* 包' },
  {
    pattern: /\bprocess\.(env|stderr|stdout|exit)\b/,
    why: 'core 层不能碰 process；日志与配置是工具层职责',
  },
  { pattern: /from\s+['"](node:)?process['"]/, why: 'core 层不能导入 process 模块' },
  { pattern: /from\s+['"]\.\.\/(state|index)\.js['"]/, why: 'core 层不能反向依赖上层' },
];

function findTsFiles(dir) {
  const files = [];

  function walk(currentPath) {
    for (const entry of readdirSync(currentPath)) {
      const fullPath = join(currentPath, entry);
      const stat = statSync(fullPath);
      if (stat.isDirectory()) {
        walk(fullPath);
      } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
        files.push(fullPath);
      }
    }
  }

  walk(dir);
  return files;
}

function main() {
  console.log(`检查 ${CORE_DIR} 的依赖方向…`);

  if (!existsSync(CORE_DIR)) {
    console.log('- 目录尚不存在，跳过');
    return;
  }

  const files = findTsFiles(CORE_DIR);
  if (files.length === 0) {
    console.log('- 目录为空，跳过');
    return;
  }

  let violations = 0;

  for (const file of files) {
    const lines = readFileSync(file, 'utf-8').split('\n');
    const rel = file
      .replace(REPO_ROOT + '\\', '')
      .replace(REPO_ROOT + '/', '')
      .replaceAll('\\', '/');

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // 跳过注释行，避免文档里的示例被误判
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

      for (const { pattern, why } of FORBIDDEN) {
        if (pattern.test(line)) {
          violations += 1;
          console.error(`\n❌ ${rel}:${i + 1}`);
          console.error(`   ${trimmed}`);
          console.error(`   原因：${why}`);
        }
      }
    }
  }

  if (violations > 0) {
    console.error(`\n❌ 失败：${violations} 处违规`);
    process.exit(1);
  }

  console.log(`✅ 通过：${files.length} 个文件均无违规`);
}

main();
