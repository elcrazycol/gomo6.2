// ─── Slash commands in bot chats ─────────────────────────────────────────────
// Bot messages (and the reader's own commands) are plain text on the wire, so
// `/start` used to render as ordinary white text. Splitting text leaves into
// command tokens lets the message renderer turn each one into a link-like chip
// that sends the command when tapped.
//
// Rules mirror Telegram's bot_command entity: the token starts at the beginning
// of the text or after whitespace, is `/` + 1–32 [A-Za-z0-9_], optionally
// followed by `@bot_username`. Trailing punctuation stays outside the token;
// path-like `/a/b` tokens are not commands.

export type BotCommandSegment =
  | { type: "text"; content: string }
  | { type: "command"; command: string };

const COMMAND_RE = /(^|\s)(\/[A-Za-z0-9_]{1,32}(?:@[A-Za-z0-9_]{1,32})?)(?![A-Za-z0-9_@/-])/g;

/** Split plain text into text and `/command` segments. */
export function splitBotCommands(text: string): BotCommandSegment[] {
  if (!text) return [];
  if (!text.includes("/")) return [{ type: "text", content: text }];

  const segments: BotCommandSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(COMMAND_RE)) {
    const lead = match[1];
    const command = match[2];
    const index = match.index ?? 0;
    const tokenStart = index + lead.length;

    if (tokenStart > lastIndex) {
      segments.push({ type: "text", content: text.slice(lastIndex, tokenStart) });
    }
    segments.push({ type: "command", command });
    lastIndex = tokenStart + command.length;
  }

  if (lastIndex === 0) return [{ type: "text", content: text }];
  if (lastIndex < text.length) {
    segments.push({ type: "text", content: text.slice(lastIndex) });
  }
  return segments;
}

/** True when the text contains at least one slash command token. */
export function hasBotCommand(text: string): boolean {
  return splitBotCommands(text).some((segment) => segment.type === "command");
}
