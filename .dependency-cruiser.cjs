// Regras de dependência G4, G6, G7, G8, G9 e G12 (regra própria) (dependency-cruiser).
// Rodado por scripts/gates.mjs: `depcruise api web --config .dependency-cruiser.cjs --output-type json`.
// O nome de cada regra começa com o ID da invariante (G4-..., G6-...): é assim que o
// gates.mjs liga a violação ao ID na lista final.
//
// Como os imports "invisíveis" são contados (comprovado em harness/variacoes/):
// - `tsPreCompilationDeps: true`: mantém as dependências que só existem antes da
//   compilação, ou seja, `import type {...}`, `import { type X }`, `export type {...} from`
//   e imports usados só como tipo. Sem isso o dependency-cruiser analisa o que
//   sobra DEPOIS da compilação e esses imports somem (G6 e G8 passariam a deixar
//   passar import só de tipo, sem nenhum aviso).
// - `parser: 'tsc'` (implícito em `detectJSDocImports`): todo arquivo, inclusive
//   .js/.mjs/.cjs/.jsx, é lido pelo compilador TypeScript, que vê `require()`,
//   `import()` dinâmico, `import x = require()`, `export ... from`, `export * from`,
//   tipos `import('pkg').T` e `@type {import('pkg').T}` em JSDoc.
// - `moduleSystems` inclui `tsd` (diretivas `/// <reference types="..." />`).
// - Sem `tsConfig`: o Balcão não usa `paths`, então a resolução padrão (extensões
//   .ts/.tsx/.mts/... e node_modules subindo de pasta) basta e vale igual para api/ e web/.
// - Cada regra de pacote casa o caminho RESOLVIDO (`.../node_modules/<pkg>/...`,
//   inclusive `@types/<pkg>`) e o nome NÃO resolvido (`<pkg>`, `<pkg>/sub`), para
//   pegar também pacote que não está instalado naquela pasta (ex.: openai no web/).
// - Imports relativos que não resolvem são reavaliados pelo gates.mjs com o
//   caminho normalizado contra estas mesmas regras de caminho.

const pkg = (names) => `(^|/node_modules/)(@types/)?(${names})(/|$)`

module.exports = {
  forbidden: [
    {
      name: 'G4-http-sem-prisma',
      comment: 'G4: nada em api/src/http/ importa @prisma/client (nem subpaths nem .prisma/client).',
      severity: 'error',
      from: { path: '^api/src/http/' },
      to: { path: pkg('@prisma/client|\\.prisma/client') },
    },
    {
      name: 'G4-http-sem-repositories',
      comment: 'G4: nada em api/src/http/ importa módulos de api/src/repositories/.',
      severity: 'error',
      from: { path: '^api/src/http/' },
      to: { path: '^api/src/repositories(/|$)' },
    },
    {
      name: 'G6-services-sem-express-multer',
      comment: 'G6: nada em api/src/services/ importa express, express-serve-static-core ou multer (inclusive import só de tipo).',
      severity: 'error',
      from: { path: '^api/src/services/' },
      to: { path: pkg('express|express-serve-static-core|multer') },
    },
    {
      name: 'G6-services-sem-http',
      comment: 'G6: nada em api/src/services/ importa módulos de api/src/http/ (inclusive import só de tipo).',
      severity: 'error',
      from: { path: '^api/src/services/' },
      to: { path: '^api/src/http(/|$)' },
    },
    {
      name: 'G7-openai-so-em-integrations',
      comment: 'G7: o pacote openai só é importado em api/src/integrations/.',
      severity: 'error',
      from: { path: '^(api|web)/', pathNot: '^api/src/integrations/' },
      to: { path: pkg('openai') },
    },
    {
      name: 'G8-web-sem-api',
      comment: 'G8: nada em web/ importa arquivos de api/ (inclusive import só de tipo).',
      severity: 'error',
      from: { path: '^web/' },
      to: { path: '^api/' },
    },
    {
      // Regra própria (motivação e exemplos em harness/regras-proprias/): o worker
      // criava o próprio PrismaClient lendo process.env e services/rotas falavam
      // com o banco por fora da camada; com o ORM vazando, cada processo/cópia
      // podia apontar para um banco diferente sem passar pela config.
      name: 'G12-prisma-so-em-repositories',
      comment: 'G12: nada em api/src/ fora de api/src/repositories/ importa @prisma/client (nem subpaths nem .prisma/client, inclusive import só de tipo, require e import()).',
      severity: 'error',
      from: { path: '^api/src/', pathNot: '^api/src/repositories/' },
      to: { path: pkg('@prisma/client|\\.prisma/client') },
    },
    {
      name: 'G12-cliente-prisma-so-em-repositories',
      comment: 'G12: a instância do PrismaClient (api/src/repositories/prisma.ts) só é importada dentro de api/src/repositories/.',
      severity: 'error',
      from: { path: '^api/src/', pathNot: '^api/src/repositories/' },
      to: { path: '^api/src/repositories/prisma([.](ts|mts|cts|tsx|js|mjs|cjs|jsx))?$' },
    },
    {
      name: 'G9-sem-ciclo-api',
      comment: 'G9: nenhum import circular em api/src/.',
      severity: 'error',
      from: { path: '^api/src/' },
      to: { path: '^api/src/', circular: true },
    },
    {
      name: 'G9-sem-ciclo-web',
      comment: 'G9: nenhum import circular em web/src/.',
      severity: 'error',
      from: { path: '^web/src/' },
      to: { path: '^web/src/', circular: true },
    },
  ],
  options: {
    // Só o build (api/dist, web/dist) fica fora; nenhum arquivo de api/src ou web/src é excluído.
    // ATENÇÃO: não pôr node_modules (nem um 'dist/' sem âncora, que casa
    // node_modules/<pkg>/dist/...) em `exclude`: o exclude apaga também as
    // dependências PARA esses módulos e desliga G4/G6/G7 para pacotes resolvidos,
    // sem aviso. node_modules entra só em `doNotFollow`.
    exclude: { path: '^(api|web)/dist/' },
    doNotFollow: { path: '(^|/)node_modules/' },
    tsPreCompilationDeps: true,
    detectJSDocImports: true,
    parser: 'tsc',
    moduleSystems: ['es6', 'cjs', 'amd', 'tsd'],
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['types', 'typings', 'module', 'main'],
    },
    skipAnalysisNotInRules: false,
  },
}
