import { Fragment, type ReactNode } from 'react';
import { parseMarkdown, type Block, type Inline } from '../../shared/ai/markdown';

/** Renders the safe Markdown tree with React text nodes only; links open in a new tab through main. */
function Inlines({ items, onLink }: { items: Inline[]; onLink: (href: string) => void }): ReactNode {
  return (
    <>
      {items.map((n, i) => {
        switch (n.t) {
          case 'text':
            return <Fragment key={i}>{n.text}</Fragment>;
          case 'code':
            return (
              <code key={i} className="rounded bg-hover px-1 py-0.5 font-mono text-[12px]">
                {n.text}
              </code>
            );
          case 'strong':
            return (
              <strong key={i}>
                <Inlines items={n.children} onLink={onLink} />
              </strong>
            );
          case 'em':
            return (
              <em key={i}>
                <Inlines items={n.children} onLink={onLink} />
              </em>
            );
          case 'link':
            return (
              <button key={i} type="button" className="inline text-primary underline" title={n.href} data-testid="md-link" data-href={n.href} onClick={() => onLink(n.href)}>
                <Inlines items={n.children} onLink={onLink} />
              </button>
            );
        }
      })}
    </>
  );
}

function BlockView({ b, onLink }: { b: Block; onLink: (href: string) => void }): ReactNode {
  switch (b.t) {
    case 'p':
      return (
        <p className="my-1.5 whitespace-pre-wrap">
          <Inlines items={b.inline} onLink={onLink} />
        </p>
      );
    case 'h':
      return (
        <div className={`my-2 font-semibold ${b.level <= 2 ? 'text-[15px]' : 'text-[13px]'}`}>
          <Inlines items={b.inline} onLink={onLink} />
        </div>
      );
    case 'code':
      return (
        <pre className="my-2 overflow-x-auto rounded-lg border border-line bg-surface p-2 font-mono text-[12px]" data-lang={b.lang}>
          <code>{b.text}</code>
        </pre>
      );
    case 'ul':
    case 'ol': {
      const Tag = b.t;
      return (
        <Tag className={`my-1.5 pl-5 ${b.t === 'ul' ? 'list-disc' : 'list-decimal'}`}>
          {b.items.map((it, i) => (
            <li key={i}>
              <Inlines items={it} onLink={onLink} />
            </li>
          ))}
        </Tag>
      );
    }
    case 'quote':
      return (
        <blockquote className="my-1.5 border-l-2 border-line pl-3 text-muted">
          <Inlines items={b.inline} onLink={onLink} />
        </blockquote>
      );
    case 'hr':
      return <hr className="my-2 border-line" />;
  }
}

export function Markdown({ text, onLink }: { text: string; onLink: (href: string) => void }) {
  const blocks = parseMarkdown(text);
  return (
    <div className="break-words text-[13px] leading-relaxed" data-testid="markdown">
      {blocks.map((b, i) => (
        <BlockView key={i} b={b} onLink={onLink} />
      ))}
    </div>
  );
}
