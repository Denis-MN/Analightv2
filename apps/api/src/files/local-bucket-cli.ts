// `pnpm storage:setup`: makes the local bucket. Safe to run again.
import { setupLocalBucket } from './local-bucket.js';

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Copy .env.example to .env`);
  return value;
};

await setupLocalBucket(process.env['LABFLOW_ENV'], {
  endpoint: need('S3_ENDPOINT'),
  region: need('S3_REGION'),
  bucket: need('S3_BUCKET'),
  accessKey: need('S3_ACCESS_KEY'),
  secretKey: need('S3_SECRET_KEY'),
});
process.stdout.write('Local storage bucket is ready.\n');
