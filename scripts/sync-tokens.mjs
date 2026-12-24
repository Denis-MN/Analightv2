// `pnpm tokens:sync`: copies the Designer's tokens.css into packages/tokens
// (architecture/07 section 8). The docs folder sits next to the repo, so this
// runs on a laptop only. Never edit the copy by hand.
import { copyFileSync } from 'node:fs';

copyFileSync(
  new URL('../../docs/design/tokens/tokens.css', import.meta.url),
  new URL('../packages/tokens/src/tokens.css', import.meta.url),
);
process.stdout.write('Design tokens copied.\n');
