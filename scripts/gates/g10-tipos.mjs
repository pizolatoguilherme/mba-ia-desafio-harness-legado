#!/usr/bin/env node
// G10 (complemento do knip): export de TIPO sem uso.
//
// Por que existe: o knip considera "usado" um tipo exportado que aparece na
// assinatura de outro export usado (ex.: `export type Classification` como
// retorno de `export function classifyFake`), mesmo que nenhum arquivo importe
// o tipo. Não há opção para desligar isso. A invariante G10 pede "nenhum export
// sem uso (inclusive de tipo)", então este script reporta todo
// `export type` / `export interface` / `export enum` (e `export { T }` local de
// tipo) que nenhum outro arquivo de api/ ou web/ importa.
//
// Conta como uso: import { T } / import type { T } / import { type T },
// export { T } from / export type { T } from, import * as ns (todos usados),
// export * from (todos usados), import x = require(), require()/import()
// dinâmico (todos usados) e tipos `import('./x').T`.
// Exports de arquivos de entrada (mesmos `entry` do knip.json) não são cobrados,
// como no knip.
//
// Uso: node scripts/gates/g10-tipos.mjs  -> JSON { violations: [{ file, name, line, kind }] }
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const TS_EXTS = ['.ts', '.tsx', '.mts', '.cts']
const RESOLVE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs']
const toPosix = (p) => p.split(path.sep).join('/')

// Glob simples (**, *, ?, {a,b}) -> RegExp, para ler entry/project do knip.json.
function globToRegExp(glob) {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          re += '(?:.*/)?'
        } else re += '.*'
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '{') {
      const end = glob.indexOf('}', i)
      re += '(?:' + glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|') + ')'
      i = end
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&')
  }
  return new RegExp('^' + re + '$')
}

function walk(absDir, out) {
  let entries
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue
    const p = path.join(absDir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.isFile()) out.push(p)
  }
}

function loadWorkspaces() {
  const knip = JSON.parse(fs.readFileSync(path.join(ROOT, 'knip.json'), 'utf8'))
  const result = []
  for (const [ws, cfg] of Object.entries(knip.workspaces || {})) {
    const entry = [].concat(cfg.entry || []).map(globToRegExp)
    const project = [].concat(cfg.project || []).map(globToRegExp)
    const all = []
    walk(path.join(ROOT, ws), all)
    const files = all
      .map((abs) => ({ abs, rel: toPosix(path.relative(path.join(ROOT, ws), abs)) }))
      .filter((f) => project.some((r) => r.test(f.rel)) || entry.some((r) => r.test(f.rel)))
    result.push({ ws, files, isEntry: (rel) => entry.some((r) => r.test(rel)) })
  }
  return result
}

function resolveRelative(fromAbs, spec) {
  if (!spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(fromAbs), spec)
  const candidates = [base]
  const ext = path.extname(base)
  const stem = base.slice(0, base.length - ext.length)
  if (ext === '.js' || ext === '.jsx') candidates.push(stem + '.ts', stem + '.tsx', stem + '.d.ts')
  if (ext === '.mjs') candidates.push(stem + '.mts', stem + '.d.mts')
  if (ext === '.cjs') candidates.push(stem + '.cts', stem + '.d.cts')
  for (const e of RESOLVE_EXTS) candidates.push(base + e)
  for (const e of RESOLVE_EXTS) candidates.push(path.join(base, 'index' + e))
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c
    } catch {
      // segue
    }
  }
  return null
}

const hasExport = (node) => (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0
const hasDefault = (node) => (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Default) !== 0

function scriptKind(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (file.endsWith('.jsx')) return ts.ScriptKind.JSX
  if (/\.[cm]?js$/.test(file)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

export function checkTypeExports() {
  const workspaces = loadWorkspaces()
  const used = new Set() // `${abs}#${nome}` ou `${abs}#*`
  const declared = [] // { abs, rel, name, line, kind }

  for (const { ws, files, isEntry } of workspaces) {
    for (const f of files) {
      const text = fs.readFileSync(f.abs, 'utf8')
      const sf = ts.createSourceFile(f.abs, text, ts.ScriptTarget.Latest, true, scriptKind(f.abs))
      const isTs = TS_EXTS.some((e) => f.abs.endsWith(e))
      const localTypes = new Map()
      const wsRoot = path.join(ROOT, ws) + path.sep
      const use = (spec, name) => {
        const target = resolveRelative(f.abs, spec)
        // Import entre workspaces (web -> api) é proibido pela G8 e não conta
        // como uso: senão um import ilegal esconderia um tipo morto na api.
        if (target && target.startsWith(wsRoot)) used.add(`${target}#${name}`)
      }
      const visit = (node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const spec = node.moduleSpecifier.text
          const c = node.importClause
          if (c) {
            if (c.name) use(spec, 'default')
            if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) use(spec, '*')
            if (c.namedBindings && ts.isNamedImports(c.namedBindings)) {
              for (const el of c.namedBindings.elements) use(spec, (el.propertyName ?? el.name).text)
            }
          }
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          const spec = node.moduleSpecifier.text
          if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) use(spec, '*')
          else for (const el of node.exportClause.elements) use(spec, (el.propertyName ?? el.name).text)
        } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
          const ex = node.moduleReference.expression
          if (ex && ts.isStringLiteral(ex)) use(ex.text, '*')
        } else if (ts.isCallExpression(node)) {
          const callee = node.expression
          const arg = node.arguments[0]
          const isReq = ts.isIdentifier(callee) && callee.text === 'require'
          const isImp = callee.kind === ts.SyntaxKind.ImportKeyword
          if ((isReq || isImp) && arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) use(arg.text, '*')
        } else if (ts.isImportTypeNode(node)) {
          const lit = node.argument && ts.isLiteralTypeNode(node.argument) ? node.argument.literal : null
          if (lit && ts.isStringLiteral(lit)) {
            if (!node.qualifier || node.isTypeOf) use(lit.text, '*')
            else {
              let q = node.qualifier
              while (ts.isQualifiedName(q)) q = q.left
              use(lit.text, q.text)
            }
          }
        }
        if (isTs && (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node))) {
          const kind = ts.isTypeAliasDeclaration(node) ? 'type' : ts.isInterfaceDeclaration(node) ? 'interface' : 'enum'
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          if (node.parent === sf) localTypes.set(node.name.text, { kind, line })
          if (node.parent === sf && hasExport(node) && !hasDefault(node)) {
            declared.push({ abs: f.abs, ws, rel: f.rel, entry: isEntry(f.rel), name: node.name.text, line, kind })
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
      // export { T } / export type { T } sem `from`, de um tipo local
      for (const st of sf.statements) {
        if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) {
            const local = localTypes.get((el.propertyName ?? el.name).text)
            if (local) declared.push({ abs: f.abs, ws, rel: f.rel, entry: isEntry(f.rel), name: el.name.text, line: local.line, kind: local.kind })
          }
        }
      }
    }
  }

  const violations = []
  for (const d of declared) {
    if (d.entry) continue
    if (used.has(`${d.abs}#${d.name}`) || used.has(`${d.abs}#*`)) continue
    violations.push({ file: toPosix(path.relative(ROOT, d.abs)), name: d.name, line: d.line, kind: d.kind })
  }
  return { violations }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify(checkTypeExports(), null, 2) + '\n')
}
