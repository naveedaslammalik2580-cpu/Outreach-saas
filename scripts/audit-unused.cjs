// Advisory only. Framework conventions and dynamic imports can hide real uses.
const ts = require('typescript')
const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { dependencies, scripts } = require('../package.json')

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(file => /\.(?:[cm]?js|tsx?)$/.test(file) && existsSync(file))
const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile)
if (config.error) throw new Error(String(config.error.messageText))
const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd())
const program = ts.createProgram(files, options)
const checker = program.getTypeChecker()
const packages = new Set()
// This project invokes Prisma via npm scripts and loads PostCSS plugins by name.
if (Object.values(scripts).some(command => /\bprisma\s/.test(command))) packages.add('prisma')
const postcss = ts.sys.readFile('postcss.config.js')
if (postcss) {
  packages.add('postcss')
  for (const plugin of ['tailwindcss', 'autoprefixer']) {
    if (postcss.includes(plugin + ':')) packages.add(plugin)
  }
}
const local = new Set()
const used = new Set()
const candidates = []

function resolve(symbol) {
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(symbol) : symbol
}

function visit(node) {
  if (ts.isStringLiteralLike(node)) {
    const parent = node.parent
    if (parent.moduleSpecifier === node || (ts.isCallExpression(parent) &&
      (parent.expression.kind === ts.SyntaxKind.ImportKeyword || parent.expression.text === 'require'))) {
      const spec = node.text
      packages.add(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'))
    }
  }
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (node.moduleSpecifier) visit(node.moduleSpecifier)
    return
  }
  if (ts.isIdentifier(node)) {
    const symbol = resolve(ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node))
    if (symbol && symbol.declarations?.some(d => d.getSourceFile() !== node.getSourceFile())) {
      used.add(symbol)
    } else if (symbol && !symbol.declarations?.some(d => d.name === node)) {
      local.add(symbol)
    }
  }
  ts.forEachChild(node, visit)
}

for (const file of files) {
  const source = program.getSourceFile(file)
  if (!source) continue
  visit(source)
  if (!/^(lib|components)\//.test(file)) continue
  const moduleSymbol = checker.getSymbolAtLocation(source)
  if (!moduleSymbol) continue
  for (const entry of checker.getExportsOfModule(moduleSymbol)) {
    const symbol = resolve(entry)
    const declaration = symbol.declarations?.[0]
    if (declaration?.getSourceFile() !== source) continue
    const { line } = source.getLineAndCharacterOfPosition(declaration.getStart(source))
    candidates.push({ symbol, location: file + ':' + (line + 1) + ' ' + entry.name })
  }
}

const unused = candidates.filter(entry => !used.has(entry.symbol))
const missing = Object.keys(dependencies).filter(name => !packages.has(name))
for (const localOnly of [false, true]) {
  const group = unused.filter(entry => local.has(entry.symbol) === localOnly)
  console.log(localOnly ? 'Only local references:' : 'No references detected:', group.length)
  for (const entry of group) console.log(entry.location)
}
console.log('Runtime dependencies without a detected import:', missing.length)
for (const name of missing) console.log(name)
