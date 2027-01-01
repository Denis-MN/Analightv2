// Makes the buckets and the five keys in the production-like stack (P0-13). On a
// server the provider's console does this by hand (architecture/20, staging step 7).
// Here it proves the app works with keys that can do no more than they need:
//   files    API: read and write under tenants/, and PDFs by version. No list, no delete.
//   sweep    worker: list and delete in the files bucket. No read, no write.
//   erase    worker: list and delete versions of request forms. Nothing else.
//   reports  worker: read signatures and logos, write report PDFs. Nothing else.
//   anchors  worker: read, write and list in the anchor bucket. No delete.
// scripts/prod.mjs feeds this to node inside the app image. It is not part of it.
import { s3Request } from '@labflow/storage';

const need = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const root = {
  endpoint: need('S3_ENDPOINT'),
  region: need('S3_REGION'),
  accessKey: need('RUSTFS_ACCESS_KEY'),
  secretKey: need('RUSTFS_SECRET_KEY'),
};
const files = need('S3_BUCKET');
const anchors = need('ANCHOR_BUCKET');

async function put(what, bucket, request, fine = [200]) {
  const response = await s3Request({ ...root, bucket }, { method: 'PUT', ...request });
  await response.body?.cancel();
  if (!fine.includes(response.status)) throw new Error(`${what}: ${response.status}`);
}
// RustFS's own admin calls, signed the same way.
const admin = (what, action, query, body) =>
  put(what, 'rustfs', { key: `admin/v3/${action}`, query, body: JSON.stringify(body) });

const VERSIONING =
  '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>';
// 409: made on an earlier run.
await put('files bucket', files, {}, [200, 409]);
await put('files versioning', files, { query: { versioning: '' }, body: VERSIONING });
await put(
  'anchor bucket',
  anchors,
  { headers: { 'x-amz-bucket-object-lock-enabled': 'true' } },
  [200, 409],
);

const arn = (path) => `arn:aws:s3:::${path}`;
const allow = (actions, resources) => ({ Effect: 'Allow', Action: actions, Resource: resources });
const KEYS = [
  {
    policy: 'labflow-files',
    user: need('S3_ACCESS_KEY'),
    secret: need('S3_SECRET_KEY'),
    rules: [
      allow(['s3:GetObject', 's3:PutObject'], [arn(`${files}/tenants/*`)]),
      // A PDF is always read as the version on record (SEC-C-81).
      allow(
        ['s3:GetObjectVersion'],
        [arn(`${files}/tenants/*/report_pdf/*`), arn(`${files}/tenants/*/invoice_pdf/*`)],
      ),
    ],
  },
  {
    policy: 'labflow-sweep',
    user: need('SWEEP_ACCESS_KEY'),
    secret: need('SWEEP_SECRET_KEY'),
    rules: [
      allow(['s3:ListBucket'], [arn(files)]),
      allow(['s3:DeleteObject'], [arn(`${files}/tenants/*`)]),
    ],
  },
  {
    // The only key that can delete for good (D-116, SEC-C-78).
    policy: 'labflow-erase',
    user: need('ERASE_ACCESS_KEY'),
    secret: need('ERASE_SECRET_KEY'),
    rules: [
      allow(['s3:ListBucketVersions'], [arn(files)]),
      allow(['s3:DeleteObjectVersion'], [arn(`${files}/tenants/*/request_form/*`)]),
    ],
  },
  {
    // Draws report and invoice PDFs (P1-11b, P1-12d). It can't read one back, or a request form.
    policy: 'labflow-reports',
    user: need('REPORTS_ACCESS_KEY'),
    secret: need('REPORTS_SECRET_KEY'),
    rules: [
      allow(
        ['s3:GetObject'],
        [arn(`${files}/tenants/*/signature/*`), arn(`${files}/tenants/*/logo/*`)],
      ),
      allow(
        ['s3:PutObject'],
        [arn(`${files}/tenants/*/report_pdf/*`), arn(`${files}/tenants/*/invoice_pdf/*`)],
      ),
    ],
  },
  {
    policy: 'labflow-anchors',
    user: need('ANCHOR_ACCESS_KEY'),
    secret: need('ANCHOR_SECRET_KEY'),
    rules: [
      allow(['s3:ListBucket'], [arn(anchors)]),
      allow(['s3:GetObject', 's3:PutObject'], [arn(`${anchors}/anchors/*`)]),
    ],
  },
];
for (const { policy, user, secret, rules } of KEYS) {
  await admin(
    policy,
    'add-canned-policy',
    { name: policy },
    {
      Version: '2012-10-17',
      Statement: rules,
    },
  );
  await admin(user, 'add-user', { accessKey: user }, { secretKey: secret, status: 'enabled' });
  await admin(user, 'set-user-or-group-policy', {
    policyName: policy,
    userOrGroup: user,
    isGroup: 'false',
  });
}
process.stdout.write('Storage: 2 buckets and 5 limited keys are ready.\n');
