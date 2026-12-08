import type { Db } from "../db/client.ts";
import { logger } from "../logger.ts";
import type { Embedder } from "./embed.ts";
import { pruneUnseen, type SourceDocument, upsertDocuments } from "./store.ts";

const API = "https://api.github.com";
const MAX_MARKDOWN_FILES = 500;
const MAX_ISSUES = 1000;
const MAX_COMMENTS = 30;
type GithubContent = "markdown" | "issues" | "discussions" | "releases";
const ALL: GithubContent[] = ["markdown", "issues", "discussions", "releases"];

type Json = Record<string, unknown>;

function headers(token: string | undefined): Record<string, string> {
  return {
    accept: "application/vnd.github+json",
    "user-agent": "discord-ai-knowledge-bot",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

async function getJson(
  url: string,
  token: string | undefined,
): Promise<{ data: unknown; next: string | null }> {
  const response = await fetch(url, {
    headers: headers(token),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${url}`);
  const next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1] ?? null;
  return { data: await response.json(), next };
}

/** Walks the pages of a listing up to the requested limit. */
async function getAll(url: string, token: string | undefined, max: number): Promise<Json[]> {
  const items: Json[] = [];
  let next: string | null = url;
  while (next && items.length < max) {
    const page: { data: unknown; next: string | null } = await getJson(next, token);
    items.push(...(page.data as Json[]));
    next = page.next;
  }
  return items.slice(0, max);
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const login = (value: unknown): string => str((value as Json | null)?.login) || "unknown";

async function markdownDocs(repo: string, token: string | undefined): Promise<SourceDocument[]> {
  const info = (await getJson(`${API}/repos/${repo}`, token)).data as Json;
  const branch = str(info.default_branch) || "main";
  const tree = (await getJson(`${API}/repos/${repo}/git/trees/${branch}?recursive=1`, token))
    .data as { tree: { path: string; type: string }[] };
  const files = tree.tree
    .filter((entry) => entry.type === "blob" && /\.mdx?$/i.test(entry.path))
    .filter((entry) => !/(^|\/)(node_modules|vendor|dist)\//.test(entry.path))
    .slice(0, MAX_MARKDOWN_FILES);

  const docs: SourceDocument[] = [];
  for (const file of files) {
    const path = file.path.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(`https://raw.githubusercontent.com/${repo}/${branch}/${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Could not read ${file.path} (${response.status})`);
    const content = (await response.text()).trim();
    if (content.length < 50) continue;
    docs.push({
      sourceType: "github",
      externalId: `github:${repo}:file:${file.path}`,
      url: `https://github.com/${repo}/blob/${branch}/${path}`,
      title: `${repo} · ${file.path}`,
      content,
      metadata: { repo, kind: "markdown" },
    });
  }
  return docs;
}

async function issueDocs(repo: string, token: string | undefined): Promise<SourceDocument[]> {
  const issues = await getAll(
    `${API}/repos/${repo}/issues?state=all&sort=updated&per_page=100`,
    token,
    MAX_ISSUES,
  );
  const docs: SourceDocument[] = [];
  for (const issue of issues) {
    if (issue.pull_request) continue;
    const comments = Number(issue.comments)
      ? await getAll(`${str(issue.comments_url)}?per_page=${MAX_COMMENTS}`, token, MAX_COMMENTS)
      : [];
    const thread = comments.map((c) => `[${login(c.user)}]: ${str(c.body)}`).join("\n\n");
    docs.push({
      sourceType: "github",
      externalId: `github:${repo}:issue:${issue.number}`,
      url: str(issue.html_url),
      title: `${repo} · Issue #${issue.number}: ${str(issue.title)}`,
      content: `State: ${str(issue.state)}\n\n[${login(issue.user)}]: ${str(issue.body)}${
        thread ? `\n\n## Comments\n\n${thread}` : ""
      }`,
      metadata: { repo, kind: "issue", state: issue.state },
    });
  }
  return docs;
}

async function releaseDocs(repo: string, token: string | undefined): Promise<SourceDocument[]> {
  const releases = await getAll(`${API}/repos/${repo}/releases?per_page=100`, token, 100);
  return releases
    .filter((release) => str(release.body).trim())
    .map((release) => ({
      sourceType: "github" as const,
      externalId: `github:${repo}:release:${release.id}`,
      url: str(release.html_url),
      title: `${repo} · Release ${str(release.name) || str(release.tag_name)}`,
      content: `Published on ${str(release.published_at).slice(0, 10)}\n\n${str(release.body)}`,
      metadata: { repo, kind: "release" },
    }));
}

const DISCUSSIONS_QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    discussions(first: 50, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url body
        author { login }
        answer { body author { login } }
        comments(first: 30) { nodes { body author { login } } }
      }
    }
  }
}`;

async function discussionDocs(repo: string, token: string): Promise<SourceDocument[]> {
  const [owner, name] = repo.split("/");
  const docs: SourceDocument[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const response = await fetch(`${API}/graphql`, {
      method: "POST",
      headers: { ...headers(token), "content-type": "application/json" },
      body: JSON.stringify({ query: DISCUSSIONS_QUERY, variables: { owner, name, cursor } }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`GitHub GraphQL answered ${response.status}`);
    const body = (await response.json()) as {
      errors?: { message: string }[];
      data?: { repository?: { discussions?: { pageInfo: Json; nodes: Json[] } } };
    };
    if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join("; "));
    const discussions = body.data?.repository?.discussions;
    if (!discussions) break;

    for (const d of discussions.nodes) {
      const answer = d.answer as Json | null;
      const comments = ((d.comments as { nodes: Json[] } | null)?.nodes ?? [])
        .map((c) => `[${login(c.author)}]: ${str(c.body)}`)
        .join("\n\n");
      docs.push({
        sourceType: "github",
        externalId: `github:${repo}:discussion:${d.number}`,
        url: str(d.url),
        title: `${repo} · Discussion #${d.number}: ${str(d.title)}`,
        content: `[${login(d.author)}]: ${str(d.body)}${
          answer ? `\n\n## Accepted answer\n\n[${login(answer.author)}]: ${str(answer.body)}` : ""
        }${comments ? `\n\n## Comments\n\n${comments}` : ""}`,
        metadata: { repo, kind: "discussion" },
      });
    }
    if (!discussions.pageInfo.hasNextPage) break;
    cursor = str(discussions.pageInfo.endCursor);
  }
  return docs;
}

export type GithubStats = {
  repo: string;
  documents: number;
  created: number;
  updated: number;
  unchanged: number;
  removed: number;
  failed: string[];
};

/** Indexes a GitHub repository: Markdown, issues, discussions and releases. */
export async function ingestGithubSource(
  db: Db,
  embedder: Embedder,
  embeddingModel: string,
  repo: string,
  token: string | undefined,
): Promise<GithubStats> {
  const source = { repo };
  const startedAt = new Date();
  const stats: GithubStats = {
    repo: source.repo,
    documents: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    failed: [],
  };
  if (!/^[\w.-]+\/[\w.-]+$/.test(source.repo)) {
    throw new Error(`Invalid repository: "${source.repo}" (expected format: owner/name)`);
  }

  const loaders: Record<GithubContent, () => Promise<SourceDocument[]>> = {
    markdown: () => markdownDocs(source.repo, token),
    issues: () => issueDocs(source.repo, token),
    releases: () => releaseDocs(source.repo, token),
    discussions: () => {
      if (!token) throw new Error("discussions need GITHUB_TOKEN");
      return discussionDocs(source.repo, token);
    },
  };

  const docs: SourceDocument[] = [];
  for (const kind of ALL) {
    try {
      docs.push(...(await loaders[kind]()));
    } catch (err) {
      stats.failed.push(kind);
      logger.warn({ err, repo: source.repo, kind }, "Failed to read GitHub content");
    }
  }

  stats.documents = docs.length;
  Object.assign(stats, await upsertDocuments(db, embedder, embeddingModel, docs));
  // Only remove what disappeared if everything was read; a failure must not empty the index.
  if (!stats.failed.length) {
    stats.removed = await pruneUnseen(db, "github", `github:${source.repo}:`, startedAt);
  }
  return stats;
}
