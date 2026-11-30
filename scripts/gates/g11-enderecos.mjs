#!/usr/bin/env node
// G11 (regra própria): sem endereço fixo fora de config.
// Em api/src/ e web/src/, fora de api/src/config/ e web/src/config/ (a exceção
// que define a regra), nenhum literal de código traz:
//   - `localhost`, endereço de loopback 127.x.x.x, `0.0.0.0`, `[::1]` (ou '::1'/'::');
//   - caminho absoluto em /tmp (ou /private/tmp do macOS);
//   - URL com porta explícita (`http://host:4000`, `postgresql://u:s@db:5432/x`, ...);
//   - `host:porta` com uma porta conhecida (3000, 4000, 5173, 5432);
//   - número (ou texto) de porta conhecida usado como porta: `listen(4000)`,
//     `port: 4000`, `const apiPort = 5173`, `PORT || 4000`, `porta = '5432'`,
//     parâmetro `port = 3000`... (o mesmo número usado como tempo, ex.
//     `setInterval(f, 3000)`, não é porta e não conta).
//
// Motivação: o Balcão achava que era a única cópia no mundo (CORS fixo em
// http://localhost:5173, fallback http://localhost:4000 repetido no front,
// anexos em /tmp/balcao/uploads, porta 4000 no main.ts). Duas worktrees não
// subiam juntas. Endereço entra só pela config, que o `npm run up` preenche
// por cópia (api/.env e VITE_API_URL).
//
// Lê o código com a API do compilador TypeScript (AST, não regex no arquivo):
// comentários não contam; strings, template literals (o texto em volta de cada
// ${...}), JSX (texto e atributos) e números contam.
//
// Uso: node scripts/gates/g11-enderecos.mjs  -> JSON { violations: [{ file, line, detail }] }
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx'])
const SCOPES = [
  { dir: 'api/src', allowed: 'api/src/config/' },
  { dir: 'web/src', allowed: 'web/src/config/' },
]
const KNOWN_PORTS = new Set([3000, 4000, 5173, 5432])
const PORTS_RE = '(?:3000|4000|5173|5432)'

// Padrões procurados no texto de cada literal. Placeholders de template (${...})
// viram "x", então `http://localhost:${port}` é lido como "http://localhost:x".
const TEXT_RULES = [
  { re: /localhost/i, detail: 'localhost' },
  { re: /(^|[^\d.])127(\.\d{1,3}){3}(?![\d.])/, detail: 'endereço de loopback 127.x.x.x' },
  { re: /(^|[^\d.])0\.0\.0\.0(?![\d.])/, detail: '0.0.0.0' },
  { re: /\[::1?\]|^::1?$/, detail: 'loopback IPv6 [::1]' },
  { re: /(^|[\s"'`=:,;(]|file:\/\/)\/(private\/)?tmp(?![\w.-])/, detail: 'caminho absoluto em /tmp' },
  {
    re: /\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@'"`]*@)?(?:\[[^\]\s]*\]|[^\s/:?#@'"`]+):\d{1,5}(?!\d)/i,
    detail: 'URL com porta fixa',
  },
  { re: new RegExp(`[\\w\\].-]:${PORTS_RE}(?!\\d)`), detail: 'host:porta com porta conhecida' },
]

function listFiles(rel) {
  const out = []
  const walk = (abs) => {
    let entries
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'dist') continue
      const p = path.join(abs, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile() && EXTS.has(path.extname(e.name))) out.push(p)
    }
  }
  walk(path.join(ROOT, rel))
  return out.sort()
}

function scriptKind(file) {
  const ext = path.extname(file)
  if (ext === '.tsx') return ts.ScriptKind.TSX
  if (ext === '.jsx') return ts.ScriptKind.JSX
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

// "apiPort" -> [api, port]; "DB_PORT" -> [db, port]; "report" -> [report]
function isPortName(name) {
  if (!name) return false
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_$-]+/)
    .map((w) => w.toLowerCase())
  return words.some((w) => w === 'port' || w === 'porta' || w === 'ports' || w === 'portas')
}

function nameOf(node) {
  if (!node) return undefined
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node)) return node.text
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node)) {
    const a = node.argumentExpression
    return a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) ? a.text : undefined
  }
  if (ts.isComputedPropertyName(node)) return nameOf(node.expression)
  if (ts.isCallExpression(node)) return nameOf(node.expression)
  return undefined
}

// Alguma referência dentro de `node` tem nome de porta? (ex.: process.env.PORT, env.apiPort)
function mentionsPortName(node) {
  let found = false
  const visit = (n) => {
    if (found) return
    if ((ts.isIdentifier(n) && isPortName(n.text)) || ((ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) && isPortName(nameOf(n)))) {
      found = true
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

function portValue(node) {
  if (ts.isNumericLiteral(node)) {
    const v = Number(node.text.replace(/_/g, ''))
    return KNOWN_PORTS.has(v) ? v : null
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    const m = node.text.match(new RegExp(`^:?(${PORTS_RE})$`))
    return m ? Number(m[1]) : null
  }
  return null
}

const CONVERTERS = new Set(['Number', 'String', 'parseInt', 'parseFloat'])

// O literal de porta está sendo usado como porta?
function usedAsPort(lit) {
  let node = lit
  let parent = node.parent
  // Sobe pelos invólucros que não mudam o papel do valor.
  for (;;) {
    if (!parent) return false
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isTypeAssertionExpression(parent) ||
      (ts.isSatisfiesExpression && ts.isSatisfiesExpression(parent)) ||
      (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.PlusToken)
    ) {
      node = parent
      parent = node.parent
      continue
    }
    if (ts.isConditionalExpression(parent) && parent.condition !== node) {
      if (mentionsPortName(parent.condition)) return true
      node = parent
      parent = node.parent
      continue
    }
    if (
      ts.isBinaryExpression(parent) &&
      [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(parent.operatorToken.kind)
    ) {
      const other = parent.left === node ? parent.right : parent.left
      if (mentionsPortName(other)) return true // process.env.PORT || 4000
      node = parent
      parent = node.parent
      continue
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(node) && CONVERTERS.has(nameOf(parent.expression))) {
      node = parent
      parent = node.parent
      continue
    }
    break
  }
  // Onde o valor vai parar.
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    const callee = nameOf(parent.expression)
    return (parent.arguments ?? []).includes(node) && (callee === 'listen' || isPortName(callee))
  }
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isEnumMember(parent)) &&
    parent.initializer === node
  ) {
    const n = ts.isBindingElement(parent) ? (parent.propertyName ?? parent.name) : parent.name
    return isPortName(nameOf(n))
  }
  if (ts.isBinaryExpression(parent) && parent.right === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return isPortName(nameOf(parent.left))
  }
  if (ts.isJsxAttribute(parent) || (ts.isJsxExpression(parent) && parent.parent && ts.isJsxAttribute(parent.parent))) {
    const attr = ts.isJsxAttribute(parent) ? parent : parent.parent
    return isPortName(attr.name.getText())
  }
  return false
}

// Texto de um template com cada ${...} trocado por "x".
function templateText(node) {
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  let text = node.head.text
  for (const span of node.templateSpans) text += 'x' + span.literal.text
  return text
}

function analyze(file) {
  const text = fs.readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file))
  const found = []
  const report = (node, detail) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
    found.push({ line: line + 1, detail })
  }
  const checkText = (node, value) => {
    for (const r of TEXT_RULES) {
      if (r.re.test(value)) {
        report(node, `${r.detail} em literal: ${JSON.stringify(value.length > 80 ? value.slice(0, 77) + '...' : value)}`)
        return
      }
    }
  }
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      const value = ts.isStringLiteral(node) ? node.text : templateText(node)
      // Especificador de módulo (import/export/require de pacote) não é endereço.
      const p = node.parent
      const isModuleSpecifier =
        p && ((ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) && p.moduleSpecifier === node)
      if (!isModuleSpecifier) checkText(node, value)
      if (!ts.isTemplateExpression(node) && portValue(node) !== null && usedAsPort(node)) {
        report(node, `porta fixa ${portValue(node)}`)
      }
      if (ts.isTemplateExpression(node)) {
        // os ${...} podem ter literais também
        for (const span of node.templateSpans) visit(span.expression)
      }
      return
    }
    if (ts.isJsxText(node)) {
      checkText(node, node.text)
      return
    }
    if (ts.isNumericLiteral(node) && portValue(node) !== null && usedAsPort(node)) {
      report(node, `porta fixa ${portValue(node)}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

export function checkEnderecos() {
  const violations = []
  for (const scope of SCOPES) {
    for (const abs of listFiles(scope.dir)) {
      const rel = path.relative(ROOT, abs).split(path.sep).join('/')
      if (rel.startsWith(scope.allowed)) continue
      for (const v of analyze(abs)) violations.push({ file: rel, line: v.line, detail: v.detail })
    }
  }
  return { violations }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify(checkEnderecos(), null, 2) + '\n')
}
