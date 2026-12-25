/**
 * Demo bot showcasing rich messages, body buttons, stickers, custom emoji
 * entities and media groups.
 *
 *   GOMO6_BOT_TOKEN=gomo6_bot_... npx tsx examples/rich-bot.ts
 */
import { Bot } from "../src/index.js";

const bot = new Bot({
  token: process.env.GOMO6_BOT_TOKEN ?? "",
  baseUrl: process.env.GOMO6_BASE_URL ?? "http://localhost:8080",
});

bot.on("error", (err) => console.error("[bot error]", err.message));

bot.command("start", async (ctx) => {
  await ctx.reply("Привет! Команды: /rich — rich-пост, /album — альбом, /sticker — стикер.");
});

bot.command("rich", async (ctx) => {
  await ctx.replyWithRichMessage({
    markdown: [
      "# Итоги недели",
      "",
      "Привет **мир** и [сайт](https://example.com)!",
      "",
      "- [x] rich-блоки",
      "- [x] кнопки в теле",
      "- [ ] прочитать документацию",
      "",
      "> Gomo6 Rich Messages — упрощённый аналог Telegram.",
      "",
      "```ts",
      'await ctx.replyWithRichMessage({ markdown: "## Привет" });',
      "```",
      "",
      "| Поле | Значение |",
      "|---|---|",
      "| type | rich |",
      "| buttons | да |",
      "",
      "---",
      "",
      '![Пример](https://picsum.photos/seed/gomo6/640/360 "Случайная картинка")',
      "",
      '<tg-button-row align="center">',
      '  <tg-button type="callback_data" style="success" data="rich:more">Подробнее</tg-button>',
      '  <tg-button type="url" style="link" url="https://example.com">Сайт</tg-button>',
      "</tg-button-row>",
    ].join("\n"),
  });
});

bot.command("album", async (ctx) => {
  await ctx.replyWithMediaGroup([
    { type: "photo", media: "https://picsum.photos/seed/gomo6-a/640/480", caption: "Первый кадр" },
    { type: "photo", media: "https://picsum.photos/seed/gomo6-b/640/480", caption: "Второй кадр" },
  ]);
});

bot.command("sticker", async (ctx) => {
  // В реальном боте UUID стикера берут из каталога или из ctx.sticker.id
  // входящего стикера.
  const stickerId = process.env.GOMO6_STICKER_ID;
  if (!stickerId) {
    await ctx.reply("Задайте GOMO6_STICKER_ID (UUID стикера из каталога).");
    return;
  }
  await ctx.replyWithSticker(stickerId);
});

bot.command("emoji", async (ctx) => {
  const emojiId = process.env.GOMO6_EMOJI_ID;
  if (!emojiId) {
    await ctx.reply("Задайте GOMO6_EMOJI_ID (UUID кастомного эмодзи).");
    return;
  }
  await bot.sendMessage({
    chat_id: ctx.chatId,
    text: "Привет 😺",
    entities: [{ type: "custom_emoji", offset: 7, length: 2, id: emojiId }],
  });
});

bot.on("callback_query", async (ctx) => {
  await ctx.answer(`Нажато: ${ctx.data}`);
  if (ctx.data === "rich:more") {
    await ctx.reply("Кнопка внутри rich-сообщения работает как обычная inline-кнопка.");
  }
});

console.log("Rich demo bot started (long polling)");
void bot.startPolling();
