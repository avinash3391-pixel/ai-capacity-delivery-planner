import { createHash } from 'node:crypto';

export interface Chunk {
  ordinal: number;
  heading: string;
  content: string;
}

const MAX_CHARS = 2400;
const OVERLAP_CHARS = 300;

export const contentHash = (text: string) => createHash('sha256').update(text).digest('hex');

/** Converts Confluence storage format or simple HTML to plain text with Markdown-style headings preserved. */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '')
    .replace(
      /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi,
      (_match, level: string, text: string) => `\n${'#'.repeat(Number(level))} ${text}\n`
    )
    .replace(/<(?:br|\/p|\/li|\/tr|\/div)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function split(text: string): string[] {
  if (text.length <= MAX_CHARS) return [text];
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + MAX_CHARS);
    if (end < text.length) {
      const paragraph = text.lastIndexOf('\n\n', end);
      const sentence = text.lastIndexOf('. ', end);
      const cut = paragraph > start + MAX_CHARS / 2 ? paragraph : sentence > start + MAX_CHARS / 2 ? sentence + 1 : end;
      end = cut;
    }
    parts.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(end - OVERLAP_CHARS, start + 1);
  }
  return parts.filter(Boolean);
}

/** Heading-aware chunking: each chunk carries its heading path ("Release policy > Mobile"). */
export function chunkMarkdown(markdown: string, title: string): Chunk[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const path: string[] = [];
  const sections: { heading: string; body: string[] }[] = [{ heading: title, body: [] }];
  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      path.splice(heading[1].length - 1);
      path[heading[1].length - 1] = heading[2].trim();
      sections.push({ heading: [title, ...path.filter(Boolean)].join(' > '), body: [] });
    } else {
      sections[sections.length - 1].body.push(line);
    }
  }
  const chunks: Chunk[] = [];
  for (const section of sections) {
    const body = section.body.join('\n').trim();
    if (!body) continue;
    for (const part of split(body)) chunks.push({ ordinal: chunks.length, heading: section.heading, content: part });
  }
  return chunks;
}
