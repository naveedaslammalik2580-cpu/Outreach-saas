import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Test fixtures emulate partial Prisma rows and reload modules after
    // installing mocks in require.cache. Keep both checks strict in the app.
    files: ['tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-require-imports': 'warn',
    },
  },
  globalIgnores(['.next/**', '.next-*/**', '.test-build/**', 'out/**', 'build/**', 'next-env.d.ts']),
  {
    // CommonJS files legitimately use require(); the TypeScript rule
    // against it only applies to TS/ESM sources.
    files: ['**/*.cjs', 'next.config.js'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
])
