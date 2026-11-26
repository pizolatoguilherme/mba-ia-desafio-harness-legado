#!/usr/bin/env node
// G5: em api/src/, `process.env` só aparece em api/src/config/; em web/src/,
// `import.meta.env` só aparece em web/src/config/ (as duas pastas são a exceção
// que define a regra; nenhum outro arquivo fica de fora).
//
// Lê o código com a API do compilador TypeScript (AST, não regex), então pega
// as formas equivalentes de escrever o mesmo acesso:
//   process.env.X, process?.env, process['env'], process["env"], process[`env`],
//   (process as any).env, process!.env, globalThis.process.env, global.process.env,
//   globalThis['process'].env, const { env } = process, const { env: e } = process,
//   ({ env } = process), import { env } from 'process' | 'node:process',
//   export { env } from 'process', import process from 'node:process' (+ .env),
//   import * as p from 'node:process' (+ p.env), import p = require('process'),
//   require('process').env, const p = require('node:process'); p.env,
//   const p = process; p.env, (await import('node:process')).env,
//   process.getBuiltinModule('process').env, Reflect.get(process, 'env'),
//   typeof process.env, process[chave] (acesso dinâmico: pode ser env).
//   import.meta.env, import.meta['env'], const { env } = import.meta,
//   const m = import.meta; m.env.
//
// Uso: node scripts/gates/g5-env.mjs   -> JSON { violations: [{ file, line, detail }] }
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx'])
const SCOPES = [
  { dir: 'api/src', allowed: 'api/src/config/', kind: 'process' },
  { dir: 'web/src', allowed: 'web/src/config/', kind: 'meta' },
]
const PROCESS_MODULES = new Set(['process', 'node:process'])
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self'])

export function listFiles(rel) {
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

function unwrap(e) {
  while (
    e &&
    (ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isTypeAssertionExpression(e) ||
      (ts.isSatisfiesExpression && ts.isSatisfiesExpression(e)) ||
      ts.isAwaitExpression(e))
  ) {
    e = e.expression
  }
  return e
}

// Nome estático acessado: obj.nome, obj['nome'], obj[`nome`]. null = dinâmico.
function accessedName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node)) {
    const arg = unwrap(node.argumentExpression)
    if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) return arg.text
    return null
  }
  return undefined
}

const isStringArg = (call, values) => {
  const a = call.arguments[0] && unwrap(call.arguments[0])
  return Boolean(a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) && values.has(a.text))
}

function bindingHasEnv(pattern) {
  if (!ts.isObjectBindingPattern(pattern)) return false
  return pattern.elements.some((el) => {
    const key = el.propertyName ?? el.name
    if (ts.isIdentifier(key) || ts.isStringLiteral(key)) return key.text === 'env'
    if (ts.isComputedPropertyName(key)) {
      const k = unwrap(key.expression)
      return !(ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k)) || k.text === 'env'
    }
    return false
  })
}

function objectLiteralHasEnv(obj) {
  if (!ts.isObjectLiteralExpression(obj)) return false
  return obj.properties.some((p) => {
    if (ts.isShorthandPropertyAssignment(p)) return p.name.text === 'env'
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return p.name.text === 'env'
    return false
  })
}

function analyze(file, kind) {
  const text = fs.readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file))
  const aliases = new Set(kind === 'process' ? ['process'] : [])
  const found = []
  const report = (node, detail) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
    found.push({ line: line + 1, detail })
  }

  // O objeto é `process` (ou um apelido dele)?
  const isProcess = (e) => {
    e = unwrap(e)
    if (!e) return false
    if (ts.isIdentifier(e)) return aliases.has(e.text)
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
      const name = accessedName(e)
      const obj = unwrap(e.expression)
      if (name === 'process' && obj && ts.isIdentifier(obj) && GLOBAL_OBJECTS.has(obj.text)) return true
      if (name === 'default' && isProcess(e.expression)) return true
      return false
    }
    if (ts.isCallExpression(e)) {
      const callee = unwrap(e.expression)
      if (callee.kind === ts.SyntaxKind.ImportKeyword && isStringArg(e, PROCESS_MODULES)) return true
      if (ts.isIdentifier(callee) && callee.text === 'require' && isStringArg(e, PROCESS_MODULES)) return true
      if (
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        accessedName(callee) === 'getBuiltinModule' &&
        isStringArg(e, PROCESS_MODULES)
      ) {
        return true
      }
    }
    return false
  }

  // O objeto é `import.meta` (ou um apelido dele)?
  const isImportMeta = (e) => {
    e = unwrap(e)
    if (!e) return false
    if (ts.isMetaProperty(e)) return e.keywordToken === ts.SyntaxKind.ImportKeyword && e.name.text === 'meta'
    if (ts.isIdentifier(e)) return aliases.has(e.text)
    return false
  }

  const isTarget = kind === 'process' ? isProcess : isImportMeta
  const what = kind === 'process' ? 'process.env' : 'import.meta.env'

  // 1) Apelidos (const p = process; import p from 'node:process'; ...), até estabilizar.
  let changed = true
  while (changed) {
    changed = false
    const add = (name) => {
      if (!aliases.has(name)) {
        aliases.add(name)
        changed = true
      }
    }
    const visit = (node) => {
      if (kind === 'process' && ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        if (PROCESS_MODULES.has(node.moduleSpecifier.text) && node.importClause) {
          const c = node.importClause
          if (c.name) add(c.name.text)
          if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) add(c.namedBindings.name.text)
          if (c.namedBindings && ts.isNamedImports(c.namedBindings)) {
            for (const el of c.namedBindings.elements) {
              if ((el.propertyName ?? el.name).text === 'default') add(el.name.text)
            }
          }
        }
      }
      if (kind === 'process' && ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        const ex = node.moduleReference.expression
        if (ex && ts.isStringLiteral(ex) && PROCESS_MODULES.has(ex.text)) add(node.name.text)
      }
      if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name) && isTarget(node.initializer)) {
        add(node.name.text)
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left) &&
        isTarget(node.right)
      ) {
        add(node.left.text)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  // 2) Acessos a .env.
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = accessedName(node)
      if (isTarget(node.expression)) {
        if (name === 'env') report(node, `${what}`)
        else if (name === null) report(node, `acesso dinâmico a ${kind === 'process' ? 'process' : 'import.meta'}[...] (pode ser env)`)
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer && bindingHasEnv(node.name) && isTarget(node.initializer)) {
      report(node, `desestruturação de env de ${kind === 'process' ? 'process' : 'import.meta'}`)
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      objectLiteralHasEnv(unwrap(node.left)) &&
      isTarget(node.right)
    ) {
      report(node, `desestruturação de env de ${kind === 'process' ? 'process' : 'import.meta'}`)
    }
    if (kind === 'process' && ts.isQualifiedName(node) && node.right.text === 'env' && ts.isIdentifier(node.left) && aliases.has(node.left.text)) {
      report(node, 'typeof process.env')
    }
    if (kind === 'process' && (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))) {
      const spec = node.moduleSpecifier
      if (spec && ts.isStringLiteral(spec) && PROCESS_MODULES.has(spec.text)) {
        const named = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause
        if (named && (ts.isNamedImports(named) || ts.isNamedExports(named))) {
          for (const el of named.elements) {
            if ((el.propertyName ?? el.name).text === 'env') report(el, `${ts.isImportDeclaration(node) ? 'import' : 'export'} { env } from '${spec.text}'`)
          }
        }
        if (ts.isExportDeclaration(node) && !node.exportClause) report(node, `export * from '${spec.text}'`)
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression)
      if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'Reflect' &&
        callee.name.text === 'get' &&
        node.arguments.length >= 2 &&
        isTarget(node.arguments[0])
      ) {
        const k = unwrap(node.arguments[1])
        if (!(ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k)) || k.text === 'env') report(node, `Reflect.get(..., 'env')`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

export function checkEnv() {
  const violations = []
  for (const scope of SCOPES) {
    for (const abs of listFiles(scope.dir)) {
      const rel = path.relative(ROOT, abs).split(path.sep).join('/')
      if (rel.startsWith(scope.allowed)) continue
      for (const v of analyze(abs, scope.kind)) violations.push({ file: rel, line: v.line, detail: v.detail })
    }
  }
  return { violations }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify(checkEnv(), null, 2) + '\n')
}
