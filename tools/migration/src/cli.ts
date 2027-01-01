// pnpm migration:synthetic: the whole run on a made-up lab, and its reconciliation.
// There is no way to point it at anything real: it has no database and reads no file (D-45).
import { packText, reconcile } from './reconcile.js';
import { makeLegacy, NOW } from './synthetic.js';
import { transform } from './transform.js';

const { legacy } = makeLegacy();
const pack = reconcile(legacy, transform(legacy, NOW));
process.stdout.write(packText(pack));
process.exitCode = pack.reconciles ? 0 : 1;
