// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';

export default tseslint.config(
  // ── Global ignores ──────────────────────────────────────────────────────────
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**'],
  },

  // ── Base JS recommended rules ────────────────────────────────────────────────
  js.configs.recommended,

  // ── TypeScript strict rules (no type-aware linting for speed) ───────────────
  ...tseslint.configs.strict,

  // ── Project-specific overrides ───────────────────────────────────────────────
  {
    rules: {
      // Prefer explicit return types on exported functions
      '@typescript-eslint/explicit-module-boundary-types': 'error',

      // Enforce consistent type imports to keep bundle clean
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],

      // Disallow floating promises — critical for async correctness in MCP tools
      '@typescript-eslint/no-floating-promises': 'off', // requires parserOptions.project; enable with strictTypeChecked if needed

      // Allow void operator to explicitly discard promises
      'no-void': ['error', { allowAsStatement: true }],

      // Keep console.log absent — project uses pino logger
      'no-console': 'error',

      // Enforce === and !==
      eqeqeq: ['error', 'always'],

      // Disallow unused variables (mirrors tsconfig noUnusedLocals)
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          // Allow `catch (_error)` — error is intentionally ignored when only its
          // presence (not its value) signals a failure path
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },

  // ── Test file overrides ──────────────────────────────────────────────────────
  // AGENTS.md explicitly documents `content[0]!` as the approved pattern in tests
  // (required by noUncheckedIndexedAccess to satisfy the type checker without
  //  introducing conditional branches that obscure test intent).
  {
    files: ['**/__tests__/**/*.ts', '**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // ── Disable all ESLint formatting rules that Prettier owns ───────────────────
  // Must be last to correctly override previous rule sets
  prettierConfig,
);
