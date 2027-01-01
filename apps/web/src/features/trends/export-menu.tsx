// Taking the chart out as a picture (W-04, REQ-LAB-14). The API records it first: no record,
// no picture. The PDF comes next.
import { exportTrend } from '@labflow/contracts';
import { useMutation } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import type { RefObject } from 'react';
import type { Trend } from '../../shared/data/trends.js';
import { call } from '../../shared/lib/api.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { buttonClass } from '../../shared/ui/button.js';
import { usePortal } from '../../shared/ui/portal.js';
import { ErrorNote } from '../../shared/ui/surface.js';
import { savePicture } from './picture.js';

interface Props {
  readonly labId: string;
  readonly patientId: string;
  readonly trend: Trend;
  readonly from: string | null;
  readonly chart: RefObject<SVGSVGElement | null>;
}

/** Only for a wide screen: a phone is for looking (D-36). */
export function ExportMenu({ labId, patientId, trend: { test, points }, from, chart }: Props) {
  const portal = usePortal();
  const save = useMutation({
    mutationFn: async () => {
      const drawn = chart.current;
      const [first, last] = [points[0], points.at(-1)];
      if (!drawn || !first || !last) return;
      const facts = await call(exportTrend, {
        params: { labId, patientId, testId: test.id },
        body: { format: 'png', from },
      });
      const unit = test.unit === null ? '' : `, ${test.unit}`;
      await savePicture(
        drawn,
        {
          head: [
            facts.lab,
            `${test.name}${unit} · ${dayOf(first.collected.date)} to ${dayOf(last.collected.date)}`,
          ],
          foot: `Patient ID ${facts.patientNumber} · Exported ${dayOf(facts.exported.date)}, ${facts.exported.time}`,
        },
        // The ID, never the name.
        `${facts.patientNumber}-${test.code}-trend.png`,
      );
    },
  });
  return (
    <div className="flex flex-col gap-2 max-md:hidden">
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger
          disabled={save.isPending}
          className={`${buttonClass('secondary')} self-start`}
        >
          Export <ChevronDown aria-hidden className="size-4" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={portal}>
          <DropdownMenu.Content
            align="end"
            sideOffset={6}
            className="z-20 w-[280px] rounded-lg border border-line bg-surface p-2 shadow-md"
          >
            <DropdownMenu.Item
              className="cursor-pointer rounded-sm px-3 py-2 outline-none data-highlighted:bg-sunken data-highlighted:text-ink"
              onSelect={() => {
                save.mutate();
              }}
            >
              PNG image
              <span className="text-small block text-muted">
                Marked Confidential. Every export is logged.
              </span>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {save.error && <ErrorNote>{actionError(save.error)}</ErrorNote>}
    </div>
  );
}
