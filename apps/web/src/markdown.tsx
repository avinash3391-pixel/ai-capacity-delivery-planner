import { Fragment, type ReactNode } from 'react';

// Bold, italic (not inside identifiers like get_team_capacity) and inline code.
const INLINE = /(\*\*[^*]+\*\*|(?<!\w)_[^_]+_(?!\w)|`[^`]+`)/g;

function inline(text: string): ReactNode[] {
  return text
    .split(INLINE)
    .filter(Boolean)
    .map((part, index) => {
      if (part.length > 4 && part.startsWith('**') && part.endsWith('**'))
        return <strong key={index}>{part.slice(2, -2)}</strong>;
      if (part.length > 2 && part.startsWith('_') && part.endsWith('_'))
        return <em key={index}>{part.slice(1, -1)}</em>;
      if (part.length > 2 && part.startsWith('`') && part.endsWith('`'))
        return <code key={index}>{part.slice(1, -1)}</code>;
      return <Fragment key={index}>{part}</Fragment>;
    });
}

const withBreaks = (text: string) =>
  text.split('\n').map((line, index) => (
    <Fragment key={index}>
      {index > 0 && <br />}
      {inline(line)}
    </Fragment>
  ));

interface Block {
  kind: 'p' | 'ul' | 'ol';
  items: string[];
}

/** Renders the Markdown subset planner answers use (paragraphs, lists, bold, italic, code) as React elements. */
export function Markdown({ text }: { text: string }) {
  const blocks: Block[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const last = blocks.at(-1);
    if (!line.trim()) {
      blocks.push({ kind: 'p', items: [] });
      continue;
    }
    const item = /^\s*(?:([-*])|\d+\.)\s+(.*)$/.exec(line);
    if (item) {
      const kind = item[1] ? 'ul' : 'ol';
      if (last?.kind === kind) last.items.push(item[2]);
      else blocks.push({ kind, items: [item[2]] });
      continue;
    }
    // Indented lines continue the previous list item ("   Why: ...").
    if (/^\s/.test(raw) && last && last.kind !== 'p' && last.items.length) {
      last.items[last.items.length - 1] += `\n${line.trim()}`;
      continue;
    }
    if (last?.kind === 'p') last.items.push(line);
    else blocks.push({ kind: 'p', items: [line] });
  }
  return (
    <>
      {blocks
        .filter((block) => block.items.length)
        .map((block, index) => {
          if (block.kind === 'p') return <p key={index}>{withBreaks(block.items.join('\n'))}</p>;
          const List = block.kind;
          return (
            <List key={index}>
              {block.items.map((entry, itemIndex) => (
                <li key={itemIndex}>{withBreaks(entry)}</li>
              ))}
            </List>
          );
        })}
    </>
  );
}
