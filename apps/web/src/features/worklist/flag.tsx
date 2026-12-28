import type { ResultFlag } from '@labflow/contracts';
import { FLAGS } from '../../shared/data/results.js';

export function Flag({ flag }: { readonly flag: ResultFlag }) {
  const { label, className } = FLAGS[flag];
  return (
    <span className={`text-small inline-block rounded-full px-2 py-1 font-medium ${className}`}>
      {label}
    </span>
  );
}
