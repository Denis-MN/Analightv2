// The lab's privacy notice as a patient reads it (W-03, W-32). Plain text only.
import type { NoticeSections } from '@labflow/contracts';

export const NOTICE_TITLES = {
  whoWeAre: 'Who we are',
  whatWeCollect: 'What we collect',
  whoSees: 'Who sees your results',
  howLong: 'How long we keep it',
  yourRights: 'Your rights',
} as const;
export type NoticeSection = keyof typeof NOTICE_TITLES;
export const NOTICE_ORDER = Object.keys(NOTICE_TITLES) as readonly NoticeSection[];

/** One section. The line about the provider belongs to who sees the results (D-87). */
export function NoticeBody({
  sections,
  name,
}: {
  readonly sections: NoticeSections;
  readonly name: NoticeSection;
}) {
  return (
    <>
      <p className="break-words whitespace-pre-line">{sections[name]}</p>
      {name === 'whoSees' && (
        <p className="break-words whitespace-pre-line">{sections.providerLine}</p>
      )}
    </>
  );
}

export function NoticeText({ sections }: { readonly sections: NoticeSections }) {
  return (
    <div className="flex flex-col gap-5">
      {NOTICE_ORDER.map((name) => (
        <section key={name} className="flex flex-col gap-1">
          <h3 className="text-h3">{NOTICE_TITLES[name]}</h3>
          <NoticeBody sections={sections} name={name} />
        </section>
      ))}
    </div>
  );
}
