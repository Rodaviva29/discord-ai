/** Lowercase, without accents or punctuation, to compare names typed by hand. */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Does the message call the bot by one of its names? Accepts variations in accents, case
 * and punctuation ("helper bot", "Helper-Bot!"), and the name followed by more letters
 * ("Helper Bots").
 */
export function callsByName(content: string, names: string[]): boolean {
  const text = ` ${normalize(content)}`;
  return (
    names
      .map(normalize)
      // Very short names would give false positives on common words.
      .filter((name) => name.length >= 4)
      .some((name) => text.includes(` ${name}`))
  );
}

/**
 * Text that only comments on the reaction the bot just made ("I reacted with 👍"). The
 * pattern covers English and Portuguese; other languages fall back to the length rule in
 * `replyText`.
 */
export function isReactionCommentary(text: string): boolean {
  return (
    text.length < 120 && /\breact(ed|ion)?\b|\breag(i|ir|iu|ido)\b|\breaç(ão|ao)\b/i.test(text)
  );
}

/** Below this length, text sent along with a reaction adds nothing to it. */
const MIN_TEXT_WITH_REACTION = 15;

/**
 * Decides what to send as text. Returns "" when there is nothing worth sending: leftovers
 * with no words ("î", "…"), and minimal phrases or commentary on the reaction when the bot
 * already reacted to the message (the reaction is the answer).
 */
export function replyText(text: string, reacted: boolean): string {
  const trimmed = text.trim();
  const letters = trimmed.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  if (letters < 2) return "";
  if (reacted && (trimmed.length < MIN_TEXT_WITH_REACTION || isReactionCommentary(trimmed))) {
    return "";
  }
  return trimmed;
}
