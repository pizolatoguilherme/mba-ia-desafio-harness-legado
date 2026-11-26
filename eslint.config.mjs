// G2: lint de api/ e web/ inteiros (src, prisma, test e arquivos de config).
// Rodado por scripts/gates.mjs com `--max-warnings 0 --format json`:
// qualquer erro OU warning reprova o gate.
//
// Regras mínimas exigidas pelo enunciado:
// - @typescript-eslint/no-unused-vars: variável, import e parâmetro sem uso;
// - @typescript-eslint/no-explicit-any: `any` explícito (parâmetro, `as any`, `any[]`...).
// Supressões não funcionam: `noInlineConfig` ignora comentários `eslint-disable`
// (e o ESLint avisa que eles não têm efeito, o que reprova pelo --max-warnings 0),
// e `ban-ts-comment` proíbe @ts-ignore, @ts-expect-error e @ts-nocheck.
// Só node_modules e dist ficam de fora; nenhum arquivo de api/src ou web/src é ignorado.
import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const ALL = ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}']

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**'] },
  {
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
  },
  { files: ALL, ...js.configs.recommended },
  ...tseslint.configs.recommended.map((c) => ({ ...c, files: c.files ?? ALL })),
  {
    files: ALL,
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          vars: 'all',
          // 'all': parâmetro sem uso antes de um usado também é acusado (com 'after-used' passava).
          args: 'all',
          // error handler do Express precisa de 4 parâmetros: (_err, _req, res, _next)
          argsIgnorePattern: '^_',
          caughtErrors: 'all',
          ignoreRestSiblings: true,
        },
      ],
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-ignore': true, 'ts-nocheck': true, 'ts-expect-error': true, 'ts-check': false },
      ],
    },
  },
  {
    files: ['api/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['web/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
  {
    files: ['web/*.{ts,mts,js,mjs,cjs}'],
    languageOptions: { globals: { ...globals.node } },
  },
)
