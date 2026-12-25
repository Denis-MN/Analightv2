/** A bare https origin, or plain http on this machine only. */
export function isStorageEndpoint(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return url.origin === value && (url.protocol === 'https:' || (local && url.protocol === 'http:'));
}
