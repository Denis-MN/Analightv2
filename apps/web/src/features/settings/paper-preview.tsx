// What the lab's reports and invoices look like at the top and the bottom (W-21,
// REQ-SET-02). Drawn at the size of an A4 page, 794 px wide, then made smaller, so
// lines break where they will on paper. The PDFs follow the same layout (W-12, W-16).
import type { ReactNode } from 'react';
import type { BrandingSettings } from './data.js';

export interface Branding {
  readonly logo: string | null;
  readonly reportHeader: string;
  readonly reportFooter: string;
  readonly invoiceFooter: string;
}

function Paper({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <figure aria-label={name} className="flex flex-col gap-1">
      <figcaption className="text-subtle">{name}</figcaption>
      <div className="w-[358px] max-[767px]:w-[320px] overflow-hidden border border-line bg-surface shadow-sm">
        <div className="w-[794px] px-12 pt-10 pb-6 text-[12px] leading-[18px] [zoom:0.45] max-[767px]:[zoom:0.4]">
          {children}
        </div>
      </div>
    </figure>
  );
}

const Row = () => <div className="h-3 rounded-sm bg-sunken" />;

export function PaperPreview({
  letterhead,
  values,
}: {
  readonly letterhead: BrandingSettings['letterhead'];
  readonly values: Branding;
}) {
  const footer = (text: string, page: string) => (
    <>
      <p className="mt-8 min-h-[18px] text-center break-words whitespace-pre-line">{text.trim()}</p>
      <div className="mt-4 flex justify-between border-t border-line pt-2 text-muted">
        <span>{page}</span>
        <span>Page 1 of 1</span>
      </div>
    </>
  );
  return (
    <div className="flex flex-col gap-4">
      <Paper name="Report">
        <div className="flex flex-col items-center border-b-2 border-ink pb-3 text-center">
          {values.logo ? (
            <img
              src={values.logo}
              alt={`Logo of ${letterhead.name}`}
              className="mb-2 h-14 max-w-full object-contain"
            />
          ) : (
            <p className="mb-2 text-[24px] leading-14 font-bold">{letterhead.name}</p>
          )}
          <p className="font-semibold break-words whitespace-pre-line">
            {values.reportHeader.trim()}
          </p>
          <p>{letterhead.address}</p>
          <p>{letterhead.contact}</p>
        </div>
        <p className="py-3 text-center text-[16px] font-bold">LABORATORY TEST REPORT</p>
        <div aria-hidden className="flex flex-col gap-3">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <Row key={n} />
          ))}
        </div>
        {footer(values.reportFooter, 'Report number')}
      </Paper>
      <Paper name="Bottom of an invoice">
        <div aria-hidden className="flex flex-col gap-3">
          <Row />
          <Row />
        </div>
        {footer(values.invoiceFooter, 'Invoice number')}
      </Paper>
    </div>
  );
}
