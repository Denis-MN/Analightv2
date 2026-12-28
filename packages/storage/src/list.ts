// Lists a bucket, page by page (P0-10b). The answer is XML with a fixed shape.
// Anything unexpected throws: a list that looks shorter than it is would make
// the anchor check or the file sweep draw the wrong conclusion.
import { s3Request, StorageError, type S3Options } from './request.js';

export interface ListedObject {
  readonly key: string;
  readonly lastModified: Date;
}
export interface ListPage {
  readonly objects: readonly ListedObject[];
  /** With a delimiter: the "folders" under the prefix. */
  readonly prefixes: readonly string[];
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};
export const text = (xml: string, tag: string): string | undefined =>
  new RegExp(`<${tag}>([^<]*)</${tag}>`)
    .exec(xml)?.[1]
    ?.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name] ?? '');
export const blocks = (xml: string, tag: string): string[] =>
  [...xml.matchAll(new RegExp(`<${tag}>(.*?)</${tag}>`, 'gs'))].map((m) => m[1] ?? '');

export async function* listObjects(
  options: S3Options,
  where: { readonly prefix: string; readonly delimiter?: '/'; readonly pageSize?: number },
): AsyncGenerator<ListPage> {
  let token: string | undefined;
  do {
    const response = await s3Request(options, {
      method: 'GET',
      query: {
        'list-type': '2',
        prefix: where.prefix,
        ...(where.delimiter ? { delimiter: where.delimiter } : {}),
        ...(where.pageSize ? { 'max-keys': String(where.pageSize) } : {}),
        ...(token ? { 'continuation-token': token } : {}),
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new StorageError(`object storage refused the list (${String(response.status)})`);
    }
    const xml = await response.text();
    const truncated = text(xml, 'IsTruncated');
    const next = text(xml, 'NextContinuationToken');
    if (
      !xml.includes('</ListBucketResult>') ||
      (truncated !== 'true' && truncated !== 'false') ||
      (truncated === 'true' && (!next || next === token))
    ) {
      throw new StorageError('object storage sent a list we cannot read');
    }
    yield {
      objects: blocks(xml, 'Contents').map((block) => {
        const key = text(block, 'Key');
        const lastModified = new Date(text(block, 'LastModified') ?? '');
        if (!key?.startsWith(where.prefix) || Number.isNaN(lastModified.getTime())) {
          throw new StorageError('object storage sent a list we cannot read');
        }
        return { key, lastModified };
      }),
      prefixes: blocks(xml, 'CommonPrefixes').map((block) => text(block, 'Prefix') ?? ''),
    };
    token = truncated === 'true' ? next : undefined;
  } while (token);
}
