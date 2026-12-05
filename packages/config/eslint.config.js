// Shared ESLint flat config for Analight LabFlow v2.
//
// Tenancy and safety rules (P0-01, P0-03, NFR-07, doc 05 section 4, SEC-B-20,
// SEC-C-01, SEC-C-03):
//   1. No raw database driver outside the db client and withTenant() modules.
//      withTenant(ctx, fn) is the only way application code gets a DB handle.
//      Static imports, subpaths, dynamic import() and require() are all covered,
//      and import() or require() of a computed name is banned outright.
//   2. No dangerouslySetInnerHTML, innerHTML, srcdoc or other raw HTML sinks.
//      User and tenant text is always rendered escaped.
//   3. No eval in any form.
//   4. Inline eslint comments are switched off (noInlineConfig), so nobody can
//      disable these rules from inside a source file. An exception has to be
//      made here, in a reviewed config change.
//
// Changing this file touches tenancy. It needs a Security handoff.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Modules that open raw database connections. Subpaths are banned too. */
export const RAW_DB_MODULES = [
  'pg',
  'pg-pool',
  'pg-native',
  'pg-promise',
  'pg-cursor',
  'pg-query-stream',
  'postgres',
  'kysely',
  'slonik',
  '@neondatabase/serverless',
  '@vercel/postgres',
  '@electric-sql/pglite',
  'drizzle-orm/node-postgres',
  'drizzle-orm/postgres-js',
  'drizzle-orm/pg-proxy',
  'drizzle-orm/neon-serverless',
  'drizzle-orm/neon-http',
  'drizzle-orm/vercel-postgres',
  'drizzle-orm/pglite',
  '@labflow/db/pool',
];

/** The only files allowed to import a raw driver. */
export const RAW_DB_ALLOWED_FILES = [
  'packages/db/src/client/**',
  'packages/db/src/tenant/**',
  // The db package's own tests connect as the owner and app roles on labflow_test.
  'packages/db/test/**',
];

const RAW_DB_MESSAGE =
  'Raw database access is banned. Use withTenant(ctx, fn) from @labflow/db (doc 05 section 4).';

// esquery regexes can't contain "/", so it is written as \x2F.
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '\\x2F');
const RAW_DB_REGEX = `/^(${RAW_DB_MODULES.map(escapeRegex).join('|')})(\\x2F.*)?$/`;

const noRawPool = {
  'no-restricted-imports': [
    'error',
    {
      paths: RAW_DB_MODULES.map((name) => ({ name, message: RAW_DB_MESSAGE })),
      patterns: [
        {
          group: [
            ...RAW_DB_MODULES.map((name) => `${name}/**`),
            '**/client/pool',
            '**/client/pool.*',
            '@labflow/db/src/**',
          ],
          message: RAW_DB_MESSAGE,
        },
      ],
    },
  ],
};

const HTML_MESSAGE = 'Never render user text as HTML. Render it as escaped text (SEC-B-20).';
const DYNAMIC_MESSAGE = 'Load modules by a fixed name only, so the lint rules can see them.';

const restrictedSyntax = [
  // Raw database drivers by dynamic import, require or import = require.
  { selector: `ImportExpression[source.value=${RAW_DB_REGEX}]`, message: RAW_DB_MESSAGE },
  {
    selector: `CallExpression[callee.name='require'][arguments.0.value=${RAW_DB_REGEX}]`,
    message: RAW_DB_MESSAGE,
  },
  {
    selector: `TSExternalModuleReference[expression.value=${RAW_DB_REGEX}]`,
    message: RAW_DB_MESSAGE,
  },
  { selector: "ImportExpression[source.type!='Literal']", message: DYNAMIC_MESSAGE },
  {
    selector: "CallExpression[callee.name='require'][arguments.0.type!='Literal']",
    message: DYNAMIC_MESSAGE,
  },
  { selector: "CallExpression[callee.name='createRequire']", message: DYNAMIC_MESSAGE },
  { selector: "CallExpression[callee.property.name='createRequire']", message: DYNAMIC_MESSAGE },

  // Raw HTML sinks.
  { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: HTML_MESSAGE },
  { selector: "Property[key.name='dangerouslySetInnerHTML']", message: HTML_MESSAGE },
  { selector: 'JSXAttribute[name.name=/^srcdoc$/i]', message: HTML_MESSAGE },
  { selector: 'Property[key.name=/^srcdoc$/i]', message: HTML_MESSAGE },
  {
    selector:
      'AssignmentExpression > MemberExpression.left[property.name=/^(innerHTML|outerHTML|srcdoc)$/]',
    message: HTML_MESSAGE,
  },
  {
    selector:
      'CallExpression[callee.property.name=/^(insertAdjacentHTML|createContextualFragment|setHTMLUnsafe|parseHTMLUnsafe)$/]',
    message: HTML_MESSAGE,
  },
  {
    selector:
      "CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/]",
    message: HTML_MESSAGE,
  },

  // eval in every spelling the core rules might miss.
  { selector: "CallExpression[callee.name='Function']", message: 'Function() is banned.' },
  { selector: "NewExpression[callee.name='Function']", message: 'new Function is banned.' },
];

const noRawHtml = { 'no-restricted-syntax': ['error', ...restrictedSyntax] };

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
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
    rules: {
      ...noRawPool,
      ...noRawHtml,
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',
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
