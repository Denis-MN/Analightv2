// Shared ESLint flat config for Analight LabFlow v2.
//
// Tenancy and safety rules (P0-01, NFR-07, doc 05 section 4, SEC-B-20):
//   1. No raw database pool outside the db client and withTenant() modules.
//      withTenant(ctx, fn) is the only way application code gets a DB handle.
//   2. No dangerouslySetInnerHTML, and no innerHTML or outerHTML writes.
//      User and tenant text is always rendered escaped.
//
// Changing the allow lists below touches tenancy. It needs a Security handoff.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Modules that open raw database connections. */
export const RAW_DB_MODULES = [
  'pg',
  'pg-pool',
  'postgres',
  'drizzle-orm/node-postgres',
  'drizzle-orm/postgres-js',
  '@labflow/db/pool',
];

/** The only files allowed to import a raw pool. */
export const RAW_DB_ALLOWED_FILES = ['packages/db/src/client/**', 'packages/db/src/tenant/**'];

const RAW_DB_MESSAGE =
  'Raw database access is banned. Use withTenant(ctx, fn) from @labflow/db (doc 05 section 4).';

const noRawPool = {
  'no-restricted-imports': [
    'error',
    {
      paths: RAW_DB_MODULES.map((name) => ({ name, message: RAW_DB_MESSAGE })),
      patterns: [
        {
          group: ['**/client/pool', '**/client/pool.*', '@labflow/db/src/**'],
          message: RAW_DB_MESSAGE,
        },
      ],
    },
  ],
};

const HTML_MESSAGE = 'Never render user text as HTML. Render it as escaped text (SEC-B-20).';

const noRawHtml = {
  'no-restricted-syntax': [
    'error',
    { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: HTML_MESSAGE },
    { selector: "Property[key.name='dangerouslySetInnerHTML']", message: HTML_MESSAGE },
    {
      selector:
        'AssignmentExpression > MemberExpression.left[property.name=/^(innerHTML|outerHTML)$/]',
      message: HTML_MESSAGE,
    },
    {
      selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
      message: HTML_MESSAGE,
    },
    {
      selector: "CallExpression[callee.object.name='document'][callee.property.name='write']",
      message: HTML_MESSAGE,
    },
    { selector: "CallExpression[callee.name='eval']", message: 'eval is banned.' },
    { selector: "NewExpression[callee.name='Function']", message: 'new Function is banned.' },
  ],
};

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/playwright-report/**',
      '**/test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
      parserOptions: {
        projectService: {
          allowDefaultProject: ['*.js', '*.mjs', 'packages/config/*.js'],
        },
        tsconfigRootDir: repoRoot,
        ecmaFeatures: { jsx: true },
      },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      ...noRawPool,
      ...noRawHtml,
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    files: RAW_DB_ALLOWED_FILES,
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    files: ['apps/web/**'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
);
