#!/usr/bin/env node
// G13 (regra própria): a documentação para agentes não mente.
//
//   - AGENTS.md existe e tem no máximo 60 linhas (como `wc -l`);
//   - CLAUDE.md existe e referencia AGENTS.md;
//   - todo caminho citado no AGENTS.md existe no repositório: o conteúdo de cada
//     `código entre crases` (cada palavra com cara de caminho: tem "/" ou termina
//     numa extensão conhecida) e o destino de cada [link](caminho). Também os
//     links de README.md e CLAUDE.md (`@AGENTS.md` inclusive);
//   - todo `npm run <script>` (e `npm test` / `npm start`) citado no AGENTS.md ou
//     no README.md existe no package.json da pasta em que roda: a raiz, ou a
//     pasta de um `cd <pasta>` anterior na mesma linha ou no mesmo bloco de comandos
//     (```bash/sh/shell/zsh/console); `cd` para fora do repositório (outra worktree)
//     volta à raiz.
//
// Tolerados: placeholders `<...>` (o texto explica como preencher), globs (só a
// parte fixa antes do primeiro curinga precisa existir), URLs, pacotes `@escopo/x`
// e os caminhos que só existem depois da subida ou de usar agentes (GERADOS).
//
// Motivação: o CLAUDE.md original mandava rodar `npm run migrate` (não existe) e
// citava api/src/controllers/, middlewares/, api/tests/ e web/src/store/ (não
// existem). Documentação que mente ensina errado o próximo agente; aqui ela
// reprova os gates como código quebrado.
//
// Uso: node scripts/gates/g13-docs.mjs  -> JSON { violations: [{ file, line, detail }] }
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const MAX_LINES = 60
// Só existem depois do `npm run up` (.balcao/, api/.env) ou de usar worktrees de agente.
const GERADOS = ['.balcao', 'api/.env', '.claude/worktrees']
const EXTENSOES = /\.(md|mjs|cjs|js|ts|tsx|mts|json|sh|txt|patch|yml|yaml|prisma|html|css)$/
const NPM_ALIAS = { test: 'test', start: 'start' }

const exists = (rel) => fs.existsSync(path.join(ROOT, rel))
const read = (rel) => (exists(rel) ? fs.readFileSync(path.join(ROOT, rel), 'utf8') : null)

function scriptsOf(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'package.json'), 'utf8')).scripts || {}
  } catch {
    return null
  }
}

// Linhas com a informação "dentro de bloco de código cercado (```)?".
// `shell`: o bloco é de comandos (```bash, ```sh...), não de saída ou de outro texto.
function linesOf(text) {
  let fenced = false
  let shell = false
  return text.split('\n').map((line, i) => {
    const m = line.match(/^\s*(?:```|~~~)\s*([\w-]*)/)
    if (m) {
      fenced = !fenced
      shell = fenced && /^(bash|sh|shell|zsh|console)$/i.test(m[1])
    }
    return { n: i + 1, text: line, fenced: fenced || Boolean(m), fence: Boolean(m), shell }
  })
}

// Uma palavra de um trecho entre crases tem cara de caminho?
function pathCandidate(raw) {
  const t = raw.replace(/^["'(]+|["'),;:]+$/g, '')
  if (!t || t.startsWith('-') || t.startsWith('@') || t.startsWith('$')) return null
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) return null // VAR=valor
  if (/:\/\//.test(t) || /^(mailto|https?):/.test(t)) return null
  if (/[<>]/.test(t)) return null // placeholder explicado no texto
  if (!t.includes('/') && !EXTENSOES.test(t)) return null
  if (/^\d/.test(t) || /^[A-Z]\d/.test(t)) return null // 2/3, G4/G6
  return t
}

function checkPath(rel, file, line, add) {
  let p = rel.replace(/#.*$/, '').replace(/^\.\//, '')
  if (!p || p === '.') return
  const glob = p.search(/[*?{[]/)
  if (glob >= 0) {
    // glob: a parte fixa (até a última "/" antes do curinga) precisa existir
    const fixed = p.slice(0, glob).replace(/[^/]*$/, '')
    if (fixed && !exists(fixed)) add(file, line, `glob com pasta inexistente: ${rel}`)
    return
  }
  const clean = p.replace(/\/+$/, '')
  if (GERADOS.some((g) => clean === g || clean.startsWith(g + '/'))) return
  if (path.isAbsolute(clean) || clean.startsWith('..')) {
    add(file, line, `caminho fora do repositório: ${rel}`)
    return
  }
  if (!exists(clean)) add(file, line, `caminho inexistente: ${rel}`)
}

function checkLinks(file, lines, add) {
  for (const l of lines) {
    if (l.fenced) continue
    for (const m of l.text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[1]
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue
      checkPath(decodeURI(target), file, l.n, add)
    }
  }
}

function checkCodeSpans(file, lines, add) {
  for (const l of lines) {
    if (l.fenced) continue
    for (const m of l.text.matchAll(/(`+)([^`]+?)\1/g)) {
      for (const word of m[2].trim().split(/\s+/)) {
        const cand = pathCandidate(word)
        if (cand) checkPath(cand, file, l.n, add)
      }
    }
  }
}

// `cd <pasta>` muda a pasta dos comandos seguintes da mesma linha (e, dentro de um
// bloco de código, das linhas seguintes do bloco).
// Um `cd` para fora do repositório (ex.: `cd ../copia-b`, outra worktree) leva à
// raiz de outra cópia do mesmo repositório.
function resolveCd(cwd, target) {
  if (target === '~' || target.startsWith('/') || target.startsWith('$')) return null
  const p = path.posix.normalize(path.posix.join(cwd || '.', target.replace(/\/+$/, '')))
  if (p === '.' || p === '..' || p.startsWith('../')) return ''
  return p
}

function checkNpmRun(file, lines, add) {
  const cache = new Map()
  // percorre os comandos de um trecho na ordem: cd X, npm run Y, npm test...
  const re = /\bcd\s+([^\s;&|`)]+)|\bnpm\s+(?:run(?:-script)?\s+([A-Za-z0-9:._-]+)|(test|start)\b)/g
  const scan = (text, startCwd, n) => {
    let cwd = startCwd
    for (const m of text.matchAll(re)) {
      if (m[1] !== undefined) {
        cwd = resolveCd(cwd, m[1]) ?? cwd
        continue
      }
      const script = m[2] ?? NPM_ALIAS[m[3]]
      const dir = cwd || '.'
      if (!cache.has(dir)) cache.set(dir, scriptsOf(dir))
      const scripts = cache.get(dir)
      const cmd = m[0].replace(/\s+/g, ' ')
      if (scripts === null) add(file, n, `\`${cmd}\` em ${dir}/, que não tem package.json`)
      else if (!(script in scripts)) add(file, n, `\`${cmd}\`: script "${script}" não existe em ${dir === '.' ? '' : dir + '/'}package.json`)
    }
    return cwd
  }
  let blockCwd = ''
  for (const l of lines) {
    if (l.fence) {
      blockCwd = ''
      continue
    }
    if (l.fenced) {
      // bloco de comandos: o `cd` vale para as linhas seguintes do bloco;
      // bloco de saída/texto: cada linha à parte, a partir da raiz
      if (l.shell) blockCwd = scan(l.text, blockCwd, l.n)
      else scan(l.text, '', l.n)
      continue
    }
    // texto corrido: cada trecho entre crases é um comando à parte, a partir da raiz
    const spans = [...l.text.matchAll(/(`+)([^`]+?)\1/g)].map((m) => m[2])
    for (const s of spans) scan(s, '', l.n)
    scan(l.text.replace(/(`+)([^`]+?)\1/g, ' '), '', l.n)
  }
}

export function checkDocs() {
  const violations = []
  const add = (file, line, detail) => violations.push({ file, line, detail })

  const agents = read('AGENTS.md')
  if (agents === null) {
    add('AGENTS.md', 0, 'AGENTS.md não existe na raiz')
  } else {
    const count = (agents.match(/\n/g) || []).length + (agents.length && !agents.endsWith('\n') ? 1 : 0)
    if (count > MAX_LINES) add('AGENTS.md', MAX_LINES + 1, `${count} linhas (máximo ${MAX_LINES})`)
    const lines = linesOf(agents)
    checkCodeSpans('AGENTS.md', lines, add)
    checkLinks('AGENTS.md', lines, add)
    checkNpmRun('AGENTS.md', lines, add)
  }

  const claude = read('CLAUDE.md')
  if (claude === null) {
    add('CLAUDE.md', 0, 'CLAUDE.md não existe (deve apontar para o AGENTS.md)')
  } else {
    if (!/AGENTS\.md/.test(claude)) add('CLAUDE.md', 1, 'não referencia o AGENTS.md')
    const lines = linesOf(claude)
    checkLinks('CLAUDE.md', lines, add)
    for (const l of lines) {
      for (const m of l.text.matchAll(/(?:^|\s)@([^\s`]+)/g)) checkPath(m[1], 'CLAUDE.md', l.n, add)
    }
  }

  const readme = read('README.md')
  if (readme === null) {
    add('README.md', 0, 'README.md não existe')
  } else {
    const lines = linesOf(readme)
    checkLinks('README.md', lines, add)
    checkNpmRun('README.md', lines, add)
  }
  return { violations }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify(checkDocs(), null, 2) + '\n')
}
