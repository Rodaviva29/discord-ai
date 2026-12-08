import { expect, test } from "vitest";
import { toTsQuery } from "../search/hybrid.ts";
import { chunkMarkdown } from "./chunk.ts";
import { extractPage } from "./extract.ts";

test("each chunk carries the title and the heading path", () => {
  const chunks = chunkMarkdown("intro\n\n## Raids\n\ntext A\n\n### Filters\n\ntext B", "Wiki");
  expect(chunks.map((c) => c.content)).toEqual([
    "Wiki\n\nintro",
    "Wiki > Raids\n\ntext A",
    "Wiki > Raids > Filters\n\ntext B",
  ]);
});

test("a higher-level heading clears the levels below it", () => {
  const chunks = chunkMarkdown("## A\n\n### B\n\nx\n\n## C\n\ny", null);
  expect(chunks.map((c) => c.content)).toEqual(["A > B\n\nx", "C\n\ny"]);
});

test("hash signs inside code blocks are not headings", () => {
  const chunks = chunkMarkdown("## A\n\n```\n# comment\n```", null);
  expect(chunks).toHaveLength(1);
  expect(chunks[0]?.content).toContain("# comment");
});

test("long sections are split without losing text", () => {
  const paragraphs = Array.from({ length: 30 }, (_, i) => `paragraph ${i} ${"x".repeat(200)}`);
  const chunks = chunkMarkdown(`## S\n\n${paragraphs.join("\n\n")}`, null);
  expect(chunks.length).toBeGreaterThan(1);
  for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(2500);
  for (const p of paragraphs) expect(chunks.some((c) => c.content.includes(p))).toBe(true);
});

test("text search uses unique words joined by OR", () => {
  expect(toTsQuery("How do I track this? How!")).toBe("how | do | track | this");
  expect(toTsQuery("?! & | :*")).toBe("");
});

test("extraction keeps only the main content and resolves links", () => {
  const page = extractPage(
    `<html lang="en"><head><title>Raids</title></head><body><nav><a href="/x">menu</a></nav>
     <main><h1>Raids</h1><p>Text <a href="/wiki/raids#filters">here</a>.</p></main>
     <footer>footer text</footer></body></html>`,
    "https://example.test/en",
  );
  expect(page.title).toBe("Raids");
  expect(page.lang).toBe("en");
  expect(page.markdown).toContain("# Raids");
  expect(page.markdown).not.toContain("footer text");
  expect(page.markdown).not.toContain("menu");
  expect(page.links).toEqual(["https://example.test/x", "https://example.test/wiki/raids"]);
});
