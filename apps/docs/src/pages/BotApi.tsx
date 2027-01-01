import guideSource from "../../../../docs/wiki/BOT_API.md?raw";
import { MarkdownGuide } from "../components/MarkdownGuide";
import { DocPage, PageHeader, Badge } from "../components/Doc";

// First-party @witchhutbot on production — deep link opens the chat and sends
// `/start new`, which starts the bot-creation dialog.
const WITCHHUT_BOT_START_URL =
  "https://gomo6.wtf/messages?user=0ce5216b-3aba-4216-925c-76dca0b12d2a&start=new";
const GITHUB_BLOB =
  "https://github.com/elcrazycol/gomo6.2/blob/main";

const guide = guideSource
  .replace(/^# .+\n+/, "")
  .split("../../packages/bot-sdk/README.md")
  .join(`${GITHUB_BLOB}/packages/bot-sdk/README.md`)
  .split("../../packages/bot-sdk/examples/rich-bot.ts")
  .join(`${GITHUB_BLOB}/packages/bot-sdk/examples/rich-bot.ts`)
  .split("(WITCHHUT_BOT.md)")
  .join(`(${GITHUB_BLOB}/docs/wiki/WITCHHUT_BOT.md)`);

export const BotApi = () => {
  return (
    <DocPage>
      <PageHeader
        eyebrow="Bot API v2.0"
        title="Боты Gomo6"
        description="Полное руководство по созданию и использованию ботов: токен и авторизация, long polling и webhooks, сообщения, стикеры, кастомные эмодзи, альбомы, entities, rich-сообщения (редактирование, drafts/стриминг, thinking, math, медиа), клавиатуры v2, Web Apps (Mini Apps), Inline 2.0 и SDK @gomo6/bot."
        meta={
          <>
            <Badge tone="accent">Bot API v2.0</Badge>
            <Badge tone="amber">Rich Messages · Drafts</Badge>
            <Badge>Web Apps · SDK @gomo6/bot 0.4.0</Badge>
          </>
        }
        actions={
          <>
            <a
              href={WITCHHUT_BOT_START_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="doc-button doc-button-primary"
            >
              Создать бота в @witchhutbot
            </a>
            <a
              href={`${GITHUB_BLOB}/packages/bot-sdk/README.md`}
              target="_blank"
              rel="noopener noreferrer"
              className="doc-button"
            >
              SDK README ↗
            </a>
            <a
              href="https://www.npmjs.com/package/@gomo6/bot"
              target="_blank"
              rel="noopener noreferrer"
              className="doc-button doc-button-quiet"
            >
              npm ↗
            </a>
          </>
        }
      />
      <div className="doc-content">
        <MarkdownGuide source={guide} />
      </div>
    </DocPage>
  );
};

export default BotApi;
