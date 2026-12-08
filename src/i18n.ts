/**
 * Fixed, user-facing strings: slash command texts, fallback replies and the owner note
 * header. The agent's own answers are not translated here; the model writes them in the
 * language of whoever it is talking to.
 */
export type Locale = "en" | "pt";

export type StyleKey = "serious" | "funny" | "silly";

export type SyncSource = "sites" | "discord" | "github";

export type StatusData = {
  enabled: boolean;
  auto: boolean;
  style: string;
  docs: number;
  website: number;
  discord: number;
  github: number;
  messages: number;
  pendingDays: number;
  spentUsd: number;
  agentCalls: number;
  budgetUsd: number | undefined;
};

export type Strings = {
  /** Name of the language the agent defaults to, as written into its prompt. */
  language: string;
  emptyReply: string;
  errorReply: string;
  refusal: string;
  emptyMessage: string;
  ownerNote(author: string, userId: string, channelId: string | null): string;
  styleLabels: Record<StyleKey, string>;
  commands: {
    styleDescription: string;
    styleModeDescription: string;
    aiDescription: string;
    statusDescription: string;
    onDescription: string;
    offDescription: string;
    autoDescription: string;
    autoEnabledDescription: string;
    syncDescription: string;
    syncSourceDescription: string;
    syncChoices: Record<SyncSource, string>;
    teamOnly: string;
    unknownOption: string;
    styleChanged(label: string): string;
    enabled: string;
    disabled: string;
    autoChanged(on: boolean): string;
    syncRequested(source: string): string;
    syncFailed: string;
    status(data: StatusData): string;
  };
};

const en: Strings = {
  language: "English",
  emptyReply: "I couldn't come up with an answer.",
  errorReply: "Something went wrong while answering. Please try again in a moment.",
  refusal: "I can't help with that.",
  emptyMessage: "(message with no text)",
  ownerNote: (author, userId, channelId) =>
    `📨 **Note from ${author}** (<@${userId}>) ${
      channelId ? `in <#${channelId}>` : "by direct message"
    }`,
  styleLabels: { serious: "Serious", funny: "Funny", silly: "Silly" },
  commands: {
    styleDescription: "Change the bot's reply style",
    styleModeDescription: "How the bot should talk",
    aiDescription: "Control the AI assistant",
    statusDescription: "Show the assistant's state, index size and today's spend",
    onDescription: "Turn the assistant on",
    offDescription: "Turn the assistant off: it stops replying to everyone",
    autoDescription: "Turn replies and reactions without a mention on or off",
    autoEnabledDescription: "Reply without being mentioned",
    syncDescription: "Refresh a knowledge source now",
    syncSourceDescription: "What to refresh",
    syncChoices: { sites: "Websites and docs", discord: "Discord history", github: "GitHub" },
    teamOnly: "Only the team can use this command.",
    unknownOption: "Unknown option.",
    styleChanged: (label) => `Style changed to **${label}**.`,
    enabled: "Assistant **on**.",
    disabled:
      "Assistant **off**: it won't reply to anyone until you turn it back on. History is still recorded.",
    autoChanged: (on) => `Replies without a mention **${on ? "on" : "off"}**.`,
    syncRequested: (source) => `Requested: the worker will refresh this now: ${source}.`,
    syncFailed: "Couldn't request the refresh. Is the worker running?",
    status: (s) =>
      [
        `**Assistant:** ${s.enabled ? "on" : "off"}`,
        `**Replies without a mention:** ${s.auto ? "on" : "off"}`,
        `**Style:** ${s.style}`,
        `**Index:** ${s.docs} docs pages, ${s.website} website pages, ${s.discord} Discord conversations, ${s.github} GitHub documents`,
        `**Discord history:** ${s.messages} messages stored, ${s.pendingDays} days waiting to be indexed`,
        `**Today:** $${s.spentUsd.toFixed(2)} across ${s.agentCalls} agent calls (${
          s.budgetUsd === undefined ? "no limit" : `limit $${s.budgetUsd}`
        })`,
      ].join("\n"),
  },
};

const pt: Strings = {
  language: "European Portuguese",
  emptyReply: "Não consegui chegar a uma resposta.",
  errorReply: "Tive um problema a responder. Tenta outra vez daqui a pouco.",
  refusal: "Não consigo ajudar com isso.",
  emptyMessage: "(mensagem sem texto)",
  ownerNote: (author, userId, channelId) =>
    `📨 **Recado de ${author}** (<@${userId}>) ${
      channelId ? `em <#${channelId}>` : "por mensagem privada"
    }`,
  styleLabels: { serious: "Sério", funny: "Engraçado", silly: "Parvo" },
  commands: {
    styleDescription: "Muda o estilo das respostas do bot",
    styleModeDescription: "Como o bot deve falar",
    aiDescription: "Controla o assistente de IA",
    statusDescription: "Mostra o estado, o índice e o gasto de hoje",
    onDescription: "Liga o assistente",
    offDescription: "Desliga o assistente: deixa de responder a toda a gente",
    autoDescription: "Liga ou desliga as respostas e reações sem menção",
    autoEnabledDescription: "Responder sem ser mencionado",
    syncDescription: "Atualiza agora uma fonte da base de conhecimento",
    syncSourceDescription: "O que atualizar",
    syncChoices: {
      sites: "Sites e documentação",
      discord: "Histórico do Discord",
      github: "GitHub",
    },
    teamOnly: "Só a equipa pode usar este comando.",
    unknownOption: "Opção desconhecida.",
    styleChanged: (label) => `Estilo alterado para **${label}**.`,
    enabled: "Assistente **ligado**.",
    disabled:
      "Assistente **desligado**: não responde a ninguém até o voltares a ligar. O histórico continua a ser guardado.",
    autoChanged: (on) => `Respostas sem menção **${on ? "ligadas" : "desligadas"}**.`,
    syncRequested: (source) => `Pedido enviado: o worker vai atualizar agora: ${source}.`,
    syncFailed: "Não foi possível pedir a atualização. O worker está a correr?",
    status: (s) =>
      [
        `**Assistente:** ${s.enabled ? "ligado" : "desligado"}`,
        `**Respostas sem menção:** ${s.auto ? "ligadas" : "desligadas"}`,
        `**Estilo:** ${s.style}`,
        `**Índice:** ${s.docs} páginas de documentação, ${s.website} do site, ${s.discord} conversas do Discord, ${s.github} do GitHub`,
        `**Histórico do Discord:** ${s.messages} mensagens guardadas, ${s.pendingDays} dias por indexar`,
        `**Hoje:** ${s.spentUsd.toFixed(2)} $ em ${s.agentCalls} chamadas ao agente (${
          s.budgetUsd === undefined ? "sem limite" : `limite ${s.budgetUsd} $`
        })`,
      ].join("\n"),
  },
};

export function strings(locale: Locale): Strings {
  return locale === "pt" ? pt : en;
}
