// What eraseObject() does with answers a real server rarely gives (D-116, SEC-C-78).
import { expect, it } from 'vitest';
import { eraseObject, type S3Options } from '@labflow/storage';

const KEY = 'tenants/a/request_form/one.jpg';
const list = (inside: string, truncated = false) =>
  `<ListVersionsResult><IsTruncated>${String(truncated)}</IsTruncated>${inside}</ListVersionsResult>`;
const version = (n: number, key = KEY) =>
  `<Version><Key>${key}</Key><VersionId>v${String(n)}</VersionId></Version>`;

const erase = async (answers: string[], refuse = false) => {
  const deleted: string[] = [];
  const options: S3Options = {
    endpoint: 'https://files.example.test',
    region: 'ke-test-1',
    bucket: 'synthetic-files',
    accessKey: 'synthetic',
    secretKey: 'synthetic-secret-for-tests',
    fetch: (input, init) => {
      if (init?.method !== 'DELETE') {
        const next = answers.length > 1 ? answers.shift() : answers[0];
        return Promise.resolve(new Response(next));
      }
      deleted.push(new URL(input).searchParams.get('versionId') ?? 'none');
      return Promise.resolve(new Response(null, { status: refuse ? 403 : 204 }));
    },
  };
  const result = await eraseObject(options, KEY).then(
    () => 'gone',
    (e: unknown) => (e as Error).message,
  );
  return { result, deleted };
};

it('goes on until a fresh list is empty, and always names the version', async () => {
  const pages = [list(version(1) + version(2), true), list(version(3)), list('')];
  expect(await erase(pages)).toEqual({ result: 'gone', deleted: ['v1', 'v2', 'v3'] });
});

it.each([
  ['a refusal', [list(version(1))], true, 'refused to erase (403)', ['v1']],
  ['an answer that is not a list', ['<html></html>'], false, 'a list we cannot read', []],
  ["another file's version", [list(version(1, `${KEY}.bak`))], false, 'cannot read', []],
  ['an empty page with more to come', [list('', true)], false, 'still has', []],
])('does not say it is gone after %s', async (_, answers, refuse, words, deleted) => {
  const r = await erase(answers, refuse);
  expect(r.result).toContain(words);
  expect(r.deleted).toEqual(deleted);
});

it('gives up when versions keep coming back', async () => {
  expect((await erase([list(version(1))])).result).toContain('still has');
});
