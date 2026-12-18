import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**', '**/dist/**', '**/.next/**', '**/coverage/**',
      '**/.data/**', '**/src/generated/**', '**/*.tsbuildinfo',
    ],
  },
  {
    files: ['**/*.mjs'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        Buffer: 'readonly', console: 'readonly', process: 'readonly', URL: 'readonly',
        TextDecoder: 'readonly', TextEncoder: 'readonly', fetch: 'readonly',
        Headers: 'readonly', Request: 'readonly', Response: 'readonly',
        FormData: 'readonly', Blob: 'readonly',
      },
    },
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      // JSON presenters and HTTP problem payloads are dynamically typed at the
      // boundary; strict nullability and types are still enforced by tsc.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_',
      }],
    },
  },
);
