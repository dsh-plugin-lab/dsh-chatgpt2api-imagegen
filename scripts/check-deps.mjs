#!/usr/bin/env node

/**
 * 检查 src/core/ 目录下的代码是否导入了 @deepseek-ai/* 包
 * 
 * 架构约束：core 层必须零宿主依赖，不能导入任何 @deepseek-ai/* 包
 * 这是为了保持核心逻辑的独立性，便于单元测试，未来可以复用到其他场景
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'fs'
import { join } from 'path'

const CORE_DIR = 'src/core'
const HOST_SCOPE_PATTERN = /from\s+['"]@deepseek-ai\//

function findTsFiles(dir) {
  const files = []
  
  function walk(currentPath) {
    const entries = readdirSync(currentPath)
    
    for (const entry of entries) {
      const fullPath = join(currentPath, entry)
      const stat = statSync(fullPath)
      
      if (stat.isDirectory()) {
        walk(fullPath)
      } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
        files.push(fullPath)
      }
    }
  }
  
  walk(dir)
  return files
}

function checkFile(filePath) {
  const content = readFileSync(filePath, 'utf-8')
  const lines = content.split('\n')
  const violations = []
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (HOST_SCOPE_PATTERN.test(line)) {
      violations.push({
        line: i + 1,
        content: line.trim(),
      })
    }
  }
  
  return violations
}

function main() {
  console.log('检查 src/core/ 目录的依赖方向...')

  // 没有 core 目录就不判：这一步还没实现，不该让 check 变红。
  if (!existsSync(CORE_DIR)) {
    console.log(`- 目录 ${CORE_DIR} 尚不存在，跳过`)
    return
  }

  const files = findTsFiles(CORE_DIR)
  let hasViolations = false
  
  for (const file of files) {
    const violations = checkFile(file)
    
    if (violations.length > 0) {
      hasViolations = true
      console.error(`\n❌ ${file}`)
      
      for (const v of violations) {
        console.error(`   行 ${v.line}: ${v.content}`)
      }
    }
  }
  
  if (hasViolations) {
    console.error('\n❌ 检查失败：core 层不能导入 @deepseek-ai/* 包')
    console.error('   这是架构约束，违反会导致核心逻辑与宿主耦合')
    process.exit(1)
  } else {
    console.log(`✅ 检查通过：检查了 ${files.length} 个文件，未发现违规导入`)
  }
}

main()
