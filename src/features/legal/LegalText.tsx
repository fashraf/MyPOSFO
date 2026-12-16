import { Fragment, type ReactNode } from 'react';

/**
 * The terms as they are written in Ayn: "## " starts a heading, "1." a numbered clause, "a." a sub-clause, **bold**,
 * and a blank line between paragraphs. Nothing else is interpreted (no links, no HTML), so the text is always safe.
 */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? <strong key={i} className="font-semibold text-ink-900">{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>,
  );
}

export function LegalText({ text, dir, className }: { text: string; dir: 'rtl' | 'ltr'; className?: string }) {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n\s*\n|\n(?=## )/).map((b) => b.trim()).filter(Boolean);
  return (
    <div dir={dir} className={className ?? 'space-y-3 text-sm leading-7 text-ink-700'}>
      {blocks.map((block, i) => {
        if (block.startsWith('## ')) {
          const [head, ...rest] = block.split('\n');
          return (
            <Fragment key={i}>
              <h3 className="pt-3 text-base font-semibold text-ink-900" data-legal-heading>{head.slice(3)}</h3>
              {rest.length > 0 && <p>{inline(rest.join(' '))}</p>}
            </Fragment>
          );
        }
        const numbered = /^(\d+)[.)]\s+/.exec(block);
        if (numbered) {
          return (
            <p key={i} className="flex gap-2">
              <span className="numeric shrink-0 font-medium text-ink-400">{numbered[1]}.</span>
              <span>{inline(block.slice(numbered[0].length).replace(/\n/g, ' '))}</span>
            </p>
          );
        }
        const lettered = /^([a-z؀-ۿ])[.)]\s+/.exec(block);
        if (lettered) return <p key={i} className="ps-6">{inline(block.replace(/\n/g, ' '))}</p>;
        return <p key={i}>{inline(block.replace(/\n/g, ' '))}</p>;
      })}
    </div>
  );
}
