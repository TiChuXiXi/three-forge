// 本地静态编译校验：逐个解析 Vue SFC（parse + compileScript + compileTemplate），
// 捕获模板/脚本语法错误。仅用于沙箱内（无法 spawn esbuild）替代 vite build 的语法层验证。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'

const root = 'src'
const errs = []
let count = 0

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else if (name.endsWith('.vue')) check(p)
  }
}

function check(file) {
  count++
  const src = readFileSync(file, 'utf8')
  const { descriptor, errors } = parse(src, { filename: file })
  if (errors.length) {
    errs.push(`${relative(root, file)}: parse 错误 ${errors.map((e) => e.message).join('; ')}`)
    return
  }
  try {
    if (descriptor.scriptSetup || descriptor.script) {
      compileScript(descriptor, { id: file })
    }
  } catch (e) {
    errs.push(`${relative(root, file)}: script 编译错误 ${e.message}`)
  }
  try {
    if (descriptor.template) {
      compileTemplate({
        source: descriptor.template.content,
        filename: file,
        id: file,
        compilerOptions: { bindingMetadata: undefined },
      })
    }
  } catch (e) {
    errs.push(`${relative(root, file)}: template 编译错误 ${e.message}`)
  }
}

walk(root)
console.log(`已校验 ${count} 个 SFC`)
if (errs.length) {
  console.log('发现错误：')
  errs.forEach((e) => console.log('  ✗ ' + e))
  process.exit(1)
} else {
  console.log('全部 SFC 编译通过')
}