/** Names of the worker's jobs, shared with the bot so it can request them. */
export const JOBS = {
  web: "ingest-web",
  github: "ingest-github",
  discordSync: "discord-sync",
  discordIndex: "discord-index",
} as const;
