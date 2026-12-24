/**
 * Minimal echo bot.
 *
 *   GOMO6_BOT_TOKEN=gomo6_bot_... npx tsx examples/echo-bot.ts
 */
import { Bot } from "../src/index.js";

const bot = new Bot({
  token: process.env.GOMO6_BOT_TOKEN ?? "",
  baseUrl: process.env.GOMO6_BASE_URL ?? "http://localhost:8080",
});

bot.on("error", (err) => console.error("[bot error]", err.message));

bot.command("start", async (ctx) => {
  await ctx.reply("Привет! Я echo-бот. Напиши что-нибудь — повторю.");
});

bot.on("message", async (ctx) => {
  if (ctx.command) return; // handled by command router above
  await ctx.sendChatAction("typing");
  await ctx.reply(`Эхо: ${ctx.text}`);
});

bot.on("edited_message", async (ctx) => {
  await ctx.edit(`Исправлено: ${ctx.text}`);
});

bot.on("message_deleted", (ctx) => {
  console.log("deleted message", ctx.messageId, "in", ctx.chatId);
});

console.log("Echo bot started (long polling)");
await bot.startPolling();
