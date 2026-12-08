import { sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import type { documents } from "../db/schema.ts";
import type { Embedder } from "../ingest/embed.ts";
import { logger } from "../logger.ts";

export type SourceType = (typeof documents.$inferSelect)["sourceType"];

export type SearchResult = {
  chunkId: number;
  documentId: number;
  sourceType: SourceType;
  url: string | null;
  title: string | null;
  content: string;
  score: number;
};

const CANDIDATES = 40;
/** How many fused results are handed to the reranker. */
const RERANK_POOL = 30;
/**
 * Weight of each source in the final ranking. Official documentation ranks slightly above
 * conversations and issues, which can be outdated; the value was picked with `pnpm eval`.
 */
const SOURCE_WEIGHT: Record<SourceType, number> = {
  docs: 1.2,
  website: 1.1,
  discord: 1,
  github: 1,
};

/** The usual constant for reciprocal rank fusion. */
const RRF_K = 60;

/** Turns the question into a text search where matching any one word is enough. */
export function toTsQuery(query: string): string {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return [...new Set(words)].slice(0, 32).join(" | ");
}

/**
 * Hybrid search: merges the best results by meaning (vectors) and by exact text, and
 * ranks them by the sum of their positions in each list. With reranking on, a second
 * model reorders the best candidates by relevance to the question.
 */
export async function hybridSearch(
  db: Db,
  embedder: Embedder,
  query: string,
  options: {
    limit?: number;
    sources?: SourceType[];
    rerank?: boolean;
    /** Overrides the per-source weights; only for measuring their effect. */
    weights?: Record<SourceType, number>;
  } = {},
): Promise<SearchResult[]> {
  const limit = options.limit ?? 8;
  const rerank = options.rerank !== false ? embedder.rerank : undefined;
  const fetchLimit = rerank ? Math.max(limit, RERANK_POOL) : limit;
  const vector = JSON.stringify(await embedder.query(query));
  const tsQuery = toTsQuery(query);
  const sourceFilter = options.sources?.length
    ? sql`AND d.source_type IN (${sql.join(
        options.sources.map((s) => sql`${s}::source_type`),
        sql`, `,
      )})`
    : sql``;

  const result = await db.execute<{
    chunk_id: string;
    document_id: string;
    source_type: SourceType;
    url: string | null;
    title: string | null;
    content: string;
    score: number;
  }>(sql`
    WITH semantic AS (
      SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> ${vector}::vector) AS rank
      FROM chunks c JOIN documents d ON d.id = c.document_id
      WHERE c.embedding IS NOT NULL ${sourceFilter}
      ORDER BY c.embedding <=> ${vector}::vector
      LIMIT ${CANDIDATES}
    ),
    lexical AS (
      SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, q) DESC) AS rank
      FROM chunks c JOIN documents d ON d.id = c.document_id,
           to_tsquery('simple', ${tsQuery}) q
      WHERE ${tsQuery} <> '' AND c.tsv @@ q ${sourceFilter}
      ORDER BY ts_rank_cd(c.tsv, q) DESC
      LIMIT ${CANDIDATES}
    )
    SELECT c.id AS chunk_id, d.id AS document_id, d.source_type, d.url, d.title, c.content,
           (coalesce(1.0 / (${RRF_K} + semantic.rank), 0)
            + coalesce(1.0 / (${RRF_K} + lexical.rank), 0))::float8 AS score
    FROM semantic
    FULL OUTER JOIN lexical USING (id)
    JOIN chunks c USING (id)
    JOIN documents d ON d.id = c.document_id
    ORDER BY score DESC
    LIMIT ${fetchLimit}
  `);

  const results = result.rows.map((row) => ({
    chunkId: Number(row.chunk_id),
    documentId: Number(row.document_id),
    sourceType: row.source_type,
    url: row.url,
    title: row.title,
    content: row.content,
    score: row.score,
  }));

  const weights = options.weights ?? SOURCE_WEIGHT;
  const weighted = (scores: number[]) =>
    results
      .map((result, i) => ({ ...result, score: (scores[i] ?? 0) * weights[result.sourceType] }))
      .sort((x, y) => y.score - x.score)
      .slice(0, limit);

  if (rerank && results.length > 1) {
    try {
      return weighted(
        await rerank(
          query,
          results.map((r) => r.content),
        ),
      );
    } catch (err) {
      logger.warn({ err }, "Reranking failed; using the hybrid search order");
    }
  }
  return weighted(results.map((r) => r.score));
}
