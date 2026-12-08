export type StoredMessage = {
  id: string;
  authorName: string;
  content: string;
  createdAt: Date;
};

export type Conversation = { firstMessageId: string; startedAt: Date; text: string };

/** A pause longer than this separates two conversations. */
const GAP_MS = 30 * 60 * 1000;
const MAX_MESSAGES = 30;
/** Conversations with less text than this ("ok", "thanks") are not worth indexing. */
const MIN_CHARS = 60;

export function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Groups one channel's messages for a day into conversations: consecutive messages
 * without long pauses stay together. Expects the messages in chronological order.
 */
export function splitConversations(messages: StoredMessage[]): Conversation[] {
  const groups: StoredMessage[][] = [];
  let current: StoredMessage[] = [];
  for (const message of messages) {
    const previous = current[current.length - 1];
    const gap = previous ? message.createdAt.getTime() - previous.createdAt.getTime() : 0;
    if (current.length && (gap > GAP_MS || current.length >= MAX_MESSAGES)) {
      groups.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length) groups.push(current);

  const conversations: Conversation[] = [];
  for (const group of groups) {
    const first = group[0];
    if (!first) continue;
    // Blank line between messages: chunking splits on paragraphs.
    const text = group.map((m) => `[${m.authorName}]: ${m.content}`).join("\n\n");
    if (group.reduce((total, m) => total + m.content.length, 0) < MIN_CHARS) continue;
    conversations.push({ firstMessageId: first.id, startedAt: first.createdAt, text });
  }
  return conversations;
}
