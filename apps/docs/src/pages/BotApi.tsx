import { Bot, BookOpen, ExternalLink, Sparkles } from "lucide-react";
import guideSource from "../../../../docs/wiki/BOT_API.md?raw";
import { MarkdownGuide } from "../components/MarkdownGuide";

const guide = guideSource
  .split("../../packages/bot-sdk/README.md")
  .join("https://github.com/elcrazycol/gomo6.2/blob/main/packages/bot-sdk/README.md")
  .split("../../packages/bot-sdk/examples/rich-bot.ts")
  .join("https://github.com/elcrazycol/gomo6.2/blob/main/packages/bot-sdk/examples/rich-bot.ts")
  .split("(WITCHHUT_BOT.md)")
  .join("(https://github.com/elcrazycol/gomo6.2/blob/main/docs/wiki/WITCHHUT_BOT.md)");

export const BotApi = () => {
  const devDashboard = `//dev.${window.location.hostname.replace(/^(docs|dev|www)\./, "")}/bots`;
  return (
    <div className="text-gray-300">
      <div className="mb-8 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-emerald-700 shadow-lg shadow-emerald-500/10">
              <Bot className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-white">Боты Gomo6</h2>
                <span className="rounded bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-400">
                  Bot API v1
                </span>
                <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                  <Sparkles className="h-3 w-3" /> Rich Messages
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-gray-400">
                Создание бота, токен, long polling и webhooks, сообщения, стикеры, кастомные эмодзи,
                альбомы, entities, rich-сообщения с кнопками, inline-режим и SDK{" "}
                <code>@gomo6/bot</code>.
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <a
              href={devDashboard}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Создать бота
              <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href="https://github.com/elcrazycol/gomo6.2/blob/main/packages/bot-sdk/README.md"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-lg border border-gray-700/50 bg-gray-800/40 px-3 py-2 text-xs font-medium text-gray-300 transition-colors hover:border-gray-600 hover:text-white"
            >
              <BookOpen className="h-3.5 w-3.5" />
              SDK README
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      </div>

      <div className="bot-guide prose">
        <MarkdownGuide source={guide} />
      </div>
    </div>
  );
};

export default BotApi;
