// Taking the chart out (W-04, REQ-LAB-14). The API records it first: no record, no file. It
// makes the PDF. The picture is drawn here.
import { exportTrend, trendIsNumbers } from '@labflow/contracts';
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
import { saveFile } from '../../shared/lib/save-file.js';

interface Props {
  readonly labId: string;
  readonly patientId: string;
  readonly trend: Trend;
  readonly from: string | null;
  readonly chart: RefObject<SVGSVGElement | null>;
}

const ITEM =
  'cursor-pointer rounded-sm px-3 py-2 outline-none data-highlighted:bg-sunken data-highlighted:text-ink';

/** Only for a wide screen: a phone is for looking (D-36). */
export function ExportMenu({ labId, patientId, trend: { test, points }, from, chart }: Props) {
  const portal = usePortal();
  const save = useMutation({
    mutationFn: async (format: 'png' | 'pdf') => {
      const drawn = chart.current;
      const [first, last] = [points[0], points.at(-1)];
      if (!first || !last) return;
      const facts = await call(exportTrend, {
        params: { labId, patientId, testId: test.id },
        body: { format, from },
      });
      // The ID, never the name.
      const file = `${facts.patientNumber}-${test.code}-trend.${format}`;
      if (facts.pdf !== null) {
        const bytes = Uint8Array.from(atob(facts.pdf), (c) => c.charCodeAt(0));
        saveFile(new Blob([bytes], { type: 'application/pdf' }), file);
        return;
      }
      if (!drawn) return;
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
        file,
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
            {trendIsNumbers(points) && (
              <DropdownMenu.Item
                className={ITEM}
                onSelect={() => {
                  save.mutate('png');
                }}
              >
                PNG image
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item
              className={ITEM}
              onSelect={() => {
                save.mutate('pdf');
              }}
            >
              PDF, A4
            </DropdownMenu.Item>
            <p className="text-small px-3 py-2 text-muted">
              Marked Confidential. Every export is logged.
            </p>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {save.error && <ErrorNote>{actionError(save.error)}</ErrorNote>}
    </div>
  );
}
