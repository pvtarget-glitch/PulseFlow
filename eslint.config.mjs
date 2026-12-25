import tseslint from 'typescript-eslint';
export default [
  {
    ignores: [
      '**/dist/**', '**/test-results/**',
      'node_modules/**',
      'contracts/generated/**',
      '.local/**',
      'infra/mongo/init.js',
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
];
