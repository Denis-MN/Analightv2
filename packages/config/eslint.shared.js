// Shared ESLint flat config for Analight LabFlow v2. Used by the root
// eslint.config.js. It is not named eslint.config.js on purpose: ESLint 10 uses
// the config nearest each file, which would give files in this folder a
// different base path for every files pattern below.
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
//   4. Only withTenant() and the db package internals may name the tenant
//      context settings, run transaction control in a sql template, or call
//      sql.raw (SEC-C-09).
//   5. Only apps/worker may import @labflow/db/worker or pg-boss (security/21 Q6).
//   6. Inline eslint comments are switched off (noInlineConfig), so nobody can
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
  // withIdentity(): typed wrappers around the identity definer functions (security/15).
  'packages/db/src/identity/**',
  // The db package's own tests connect as the owner and app roles on labflow_test.
  'packages/db/test/**',
];

/**
 * Files that may name the tenant context settings or run transaction control
 * (SEC-C-09): the db internals, the schema guard (it pins search_path), this
 * lint config with its own tests, and one end to end test file.
 */
export const CONTEXT_ALLOWED_FILES = [
  ...RAW_DB_ALLOWED_FILES,
  'packages/db/src/guard/**',
  'packages/config/**',
  // Makes the two synthetic labs for the end to end tests, as the owner (P0-13).
  'tests/e2e/people.ts',
];

/**
 * Worker only (P0-10a, security/21 Q6): job contexts without a user, the queue
 * login, and pg-boss itself. The API writes to the outbox and never touches the
 * queue.
 */
export const WORKER_ONLY_MODULES = ['@labflow/db/worker', 'pg-boss'];
export const WORKER_ONLY_FILES = ['apps/worker/**'];

const RAW_DB_MESSAGE =
  'Raw database access is banned. Use withTenant(ctx, fn) from @labflow/db (doc 05 section 4).';

// esquery regexes can't contain "/", so it is written as \x2F.
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '\\x2F');
const moduleRegex = (names) => `/^(${names.map(escapeRegex).join('|')})(\\x2F.*)?$/`;

const WORKER_ONLY_MESSAGE =
  'Only apps/worker may use this. The API writes to the outbox instead (architecture/23).';

/** Imports of the raw driver, and of the worker-only modules unless worker is true. */
const importRules = ({ worker }) => ({
  'no-restricted-imports': [
    'error',
    {
      paths: [
        ...RAW_DB_MODULES.map((name) => ({ name, message: RAW_DB_MESSAGE })),
        ...(worker
          ? []
          : WORKER_ONLY_MODULES.map((name) => ({ name, message: WORKER_ONLY_MESSAGE }))),
      ],
      patterns: [
        ...(worker
          ? []
          : [
              {
                group: [
                  ...WORKER_ONLY_MODULES.map((name) => `${name}/**`),
                  '**/db/src/worker',
                  '**/db/src/worker.*',
                ],
                message: WORKER_ONLY_MESSAGE,
              },
            ]),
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
});

const HTML_MESSAGE = 'Never render user text as HTML. Render it as escaped text (SEC-B-20).';
const DYNAMIC_MESSAGE = 'Load modules by a fixed name only, so the lint rules can see them.';

/** The same modules by dynamic import, require or import = require. */
const noModules = (names, message) => {
  const regex = moduleRegex(names);
  return [
    { selector: `ImportExpression[source.value=${regex}]`, message },
    {
      selector: `CallExpression[callee.name='require'][arguments.0.value=${regex}]`,
      message,
    },
    { selector: `TSExternalModuleReference[expression.value=${regex}]`, message },
  ];
};
const workerOnlySyntax = noModules(WORKER_ONLY_MODULES, WORKER_ONLY_MESSAGE);

const restrictedSyntax = [
  ...noModules(RAW_DB_MODULES, RAW_DB_MESSAGE),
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

// Tenant context and transaction control belong to withTenant() alone
// (SEC-C-09). Outside the database internals, code can't name the context
// settings, run transaction control inside a sql template, or build raw SQL.
const CONTEXT_MESSAGE =
  'Only withTenant() may touch the tenant context or transactions (SEC-C-09).';
const CONTEXT_WORDS = '/set_config|app[.](tenant_id|user_id|request_id)|row_security/i';
const contextSyntax = [
  { selector: `Literal[value=${CONTEXT_WORDS}]`, message: CONTEXT_MESSAGE },
  { selector: `TemplateElement[value.raw=${CONTEXT_WORDS}]`, message: CONTEXT_MESSAGE },
  {
    selector:
      "TaggedTemplateExpression[tag.name='sql'] TemplateElement[value.raw=/\\b(begin|commit|rollback|savepoint|release|start\\s+transaction|set\\s+(local\\s+)?(role|session)|reset|discard)\\b/i]",
    message: CONTEXT_MESSAGE,
  },
  {
    selector: "MemberExpression[object.name='sql'][property.name='raw']",
    message: CONTEXT_MESSAGE,
  },
];

const noRawHtml = {
  'no-restricted-syntax': ['error', ...restrictedSyntax, ...workerOnlySyntax, ...contextSyntax],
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
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
    rules: {
      ...importRules({ worker: false }),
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
    // May name the tenant context. Every other syntax rule still applies.
    files: CONTEXT_ALLOWED_FILES,
    rules: { 'no-restricted-syntax': ['error', ...restrictedSyntax, ...workerOnlySyntax] },
  },
  {
    // The worker: its own modules only. Raw drivers and the context stay banned.
    files: WORKER_ONLY_FILES,
    rules: {
      ...importRules({ worker: true }),
      'no-restricted-syntax': ['error', ...restrictedSyntax, ...contextSyntax],
    },
  },
  {
    // Database internals: may import the driver.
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
