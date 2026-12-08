import { createHash } from "node:crypto";
import { and, eq, like, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { chunks, documents, usageLog } from "../db/schema.ts";
import { chunkMarkdown } from "./chunk.ts";
import type { Embedder } from "./embed.ts";

export type SourceDocument = {
  sourceType: (typeof documents.$inferInsert)["sourceType"];
  externalId: string;
  url: string | null;
  title: string | null;
  content: string;
  metadata?: Record<string, unknown>;
};

export type UpsertStats = { created: number; updated: number; unchanged: number };

function hashOf(doc: SourceDocument): string {
  return createHash("sha256")
    .update(`${doc.title ?? ""}\n${doc.content}`)
    .digest("hex");
}

/**
 * Stores documents and their chunks. Those unchanged since the last ingestion are only
 * marked as seen; embeddings for the rest are requested together, to make as few calls
 * as possible.
 */
export async function upsertDocuments(
  db: Db,
  embedder: Embedder,
  model: string,
  docs: SourceDocument[],
  onWait?: (seconds: number) => void,
): Promise<UpsertStats> {
  const stats: UpsertStats = { created: 0, updated: 0, unchanged: 0 };
  const pending: { doc: SourceDocument; contentHash: string; pieces: string[]; isNew: boolean }[] =
    [];

  for (const doc of docs) {
    const contentHash = hashOf(doc);
    const [existing] = await db
      .select({ id: documents.id, contentHash: documents.contentHash })
      .from(documents)
      .where(
        and(eq(documents.sourceType, doc.sourceType), eq(documents.externalId, doc.externalId)),
      );
    if (existing?.contentHash === contentHash) {
      await db
        .update(documents)
        .set({ lastSeenAt: new Date() })
        .where(eq(documents.id, existing.id));
      stats.unchanged++;
      continue;
    }
    const pieces = chunkMarkdown(doc.content, doc.title).map((c) => c.content);
    pending.push({ doc, contentHash, pieces, isNew: !existing });
  }

  const { embeddings, tokens } = await embedder.documents(
    pending.flatMap((p) => p.pieces),
    onWait,
  );

  let offset = 0;
  for (const { doc, contentHash, pieces, isNew } of pending) {
    const vectors = embeddings.slice(offset, offset + pieces.length);
    offset += pieces.length;
    await db.transaction(async (tx) => {
      const values = {
        sourceType: doc.sourceType,
        externalId: doc.externalId,
        url: doc.url,
        title: doc.title,
        contentHash,
        metadata: doc.metadata ?? {},
        lastSeenAt: new Date(),
        updatedAt: new Date(),
      };
      const [row] = await tx
        .insert(documents)
        .values(values)
        .onConflictDoUpdate({ target: [documents.sourceType, documents.externalId], set: values })
        .returning({ id: documents.id });
      if (!row) throw new Error("Failed to store the document");

      await tx.delete(chunks).where(eq(chunks.documentId, row.id));
      if (pieces.length) {
        await tx.insert(chunks).values(
          pieces.map((content, ordinal) => ({
            documentId: row.id,
            ordinal,
            content,
            embedding: vectors[ordinal],
          })),
        );
      }
    });
    stats[isNew ? "created" : "updated"]++;
  }

  if (tokens) {
    await db.insert(usageLog).values({ purpose: "embed_documents", model, inputTokens: tokens });
  }
  return stats;
}

/** Deletes a site's documents that no longer showed up in the crawl started at `since`. */
export async function pruneUnseen(
  db: Db,
  sourceType: SourceDocument["sourceType"],
  urlPrefix: string,
  since: Date,
): Promise<number> {
  const escaped = urlPrefix.replace(/[\\%_]/g, "\\$&");
  const removed = await db
    .delete(documents)
    .where(
      and(
        eq(documents.sourceType, sourceType),
        like(documents.externalId, `${escaped}%`),
        lt(documents.lastSeenAt, since),
      ),
    )
    .returning({ id: documents.id });
  return removed.length;
}

export async function countDocuments(
  db: Db,
  sourceType: SourceDocument["sourceType"],
  urlPrefix: string,
): Promise<number> {
  const escaped = urlPrefix.replace(/[\\%_]/g, "\\$&");
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(documents)
    .where(and(eq(documents.sourceType, sourceType), like(documents.externalId, `${escaped}%`)));
  return row?.n ?? 0;
}
