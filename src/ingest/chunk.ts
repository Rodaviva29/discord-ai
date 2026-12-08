export type Chunk = { content: string };

const TARGET_CHARS = 1600;
const MAX_CHARS = 2400;

type Section = { path: string[]; text: string };

/** Splits Markdown by headings, keeping each section's path of titles. */
function splitSections(markdown: string): Section[] {
  const sections: Section[] = [];
  const path: string[] = [];
  let buffer: string[] = [];
  let inFence = false;

  const flush = () => {
    const text = buffer.join("\n").trim();
    if (text) sections.push({ path: [...path], text });
    buffer = [];
  };

  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const heading = inFence ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading?.[1] && heading[2] !== undefined) {
      flush();
      path.length = heading[1].length - 1;
      path[heading[1].length - 1] = heading[2].trim();
    } else {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

/** Splits text that is too long by paragraphs and, as a last resort, by size. */
function splitLong(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (const paragraph of text.split(/\n{2,}/)) {
    if (current && current.length + paragraph.length + 2 > TARGET_CHARS) {
      parts.push(current);
      current = "";
    }
    if (paragraph.length > MAX_CHARS) {
      if (current) parts.push(current);
      current = "";
      for (let i = 0; i < paragraph.length; i += TARGET_CHARS) {
        parts.push(paragraph.slice(i, i + TARGET_CHARS));
      }
      continue;
    }
    current = current ? `${current}\n\n${paragraph}` : paragraph;
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * Splits a document into chunks for search. Each chunk carries the page title and the
 * heading path, so it makes sense on its own.
 */
export function chunkMarkdown(markdown: string, title: string | null): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of splitSections(markdown)) {
    const context = [title, ...section.path.filter(Boolean)]
      .filter((part, i, all) => part && all.indexOf(part) === i)
      .join(" > ");
    for (const part of splitLong(section.text)) {
      chunks.push({ content: context ? `${context}\n\n${part}` : part });
    }
  }
  return chunks;
}
