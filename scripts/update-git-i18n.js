/* Targeted catalog additions without rewriting unrelated translations or references. */
const fs = require('fs')
const path = require('path')
const ts = require('typescript')
const { parse, compileTemplate } = require('@vue/compiler-sfc')
const { po } = require('gettext-parser')
const root = path.resolve(__dirname, '..')
const keys = new Map()
const paths = [
  'source/app/service-providers/git', 'source/common/vue/git', 'source/win-git',
  'source/win-main/sidebar/VersionControlTab.vue', 'source/win-main/file-manager/util/file-item-context.ts',
  'source/win-main/file-manager/util/PopoverDirProps.vue', 'source/win-main/sidebar/MainSidebar.vue',
  'source/win-preferences/schema/advanced.ts'
]
function collect (code, file) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  function visit (node) {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression
      const name = ts.isPropertyAccessExpression(expression) ? expression.name.text : ts.isIdentifier(expression) ? expression.text : ''
      const arg = node.arguments?.[0]
      if ((name === 'trans' || name === 'GitError') && arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        const references = keys.get(arg.text) ?? new Set()
        references.add(file); keys.set(arg.text, references)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
function walk (relative) {
  const file = path.join(root, relative)
  if (fs.statSync(file).isDirectory()) {for (const name of fs.readdirSync(file).sort()) {walk(`${relative}/${name}`)}; return}
  const code = fs.readFileSync(file, 'utf8')
  if (file.endsWith('.ts')) {collect(code, relative)}
  if (file.endsWith('.vue')) {
    const { descriptor } = parse(code)
    collect(descriptor.scriptSetup?.content ?? descriptor.script?.content ?? '', relative)
    if (descriptor.template) {
      const compiled = compileTemplate({ source: descriptor.template.content, filename: relative, id: 'git-i18n' })
      if (compiled.errors.length) {throw new Error(`Could not extract ${relative}: ${compiled.errors.join(', ')}`)}
      collect(compiled.code, relative)
    }
  }
}
paths.forEach(walk)
for (const relative of process.argv.includes('--template-only') ? ['static/i18n.pot'] : ['static/i18n.pot', 'static/lang/en-US.po']) {
  const file = path.join(root, relative), contents = fs.readFileSync(file, 'utf8')
  const existing = po.parse(contents).translations['']
  const additions = [...keys].filter(([key]) => key !== '' && !(key in existing)).sort(([a], [b]) => a.localeCompare(b, 'en'))
  const english = relative.endsWith('en-US.po')
  const text = additions.map(([key, references]) => `\n#: ${[...references].join(' ')}\n${key.includes('%s') ? '#, javascript-format\n' : ''}msgid ${JSON.stringify(key)}\nmsgstr ${JSON.stringify(english ? key : '')}\n`).join('')
  if (text) {fs.appendFileSync(file, text)}
  console.log(`${relative}: added ${additions.length} Git messages`)
}
