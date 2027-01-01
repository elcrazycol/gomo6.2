/**
 * Demo Echo Bot — showcases the modern Gomo6 Bot API:
 * rich messages (Markdown / HTML / blocks), body buttons, reply keyboards,
 * stickers, custom emoji entities, media groups, callbacks and inline mode.
 *
 *   GOMO6_BOT_TOKEN=gomo6_bot_... npx tsx examples/echo-bot.ts
 */
import { Bot, type MessageEntity } from "../src/index.js";
import { setupBlackjack } from "./blackjack.js";

const baseUrl = process.env.GOMO6_BASE_URL ?? "http://localhost:8080";
const webAppUrl = process.env.GOMO6_WEBAPP_URL ?? "http://localhost:8081/webapp-demo.html";
const bot = new Bot({
  token: process.env.GOMO6_BOT_TOKEN ?? "",
  baseUrl,
});

bot.on("error", (err) => console.error("[demo-bot]", (err as Error).message));

const blackjack = setupBlackjack(bot);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Active streaming sessions: `${chatId}:${draftId}` → keep going? */
const activeStreams = new Map<string, boolean>();

// ── Catalog lookups (public endpoints, optional) ────────────────────────────
let stickerId: string | null = null;
let emojiId: string | null = null;

async function loadCatalog() {
  if (!/^https?:\/\//.test(baseUrl)) return;
  try {
    const res = await fetch(`${baseUrl}/api/v1/stickers?limit=1`);
    const json = await res.json();
    stickerId = json?.data?.[0]?.id ?? null;
  } catch {
    // demo still works without a sticker in the catalog
  }
  try {
    const res = await fetch(`${baseUrl}/api/v1/custom_emojis?limit=1`);
    const json = await res.json();
    emojiId = json?.data?.[0]?.id ?? null;
  } catch {
    // demo still works without a custom emoji
  }
}

const PHOTOS = [
  {
    url: "https://picsum.photos/seed/gomo6-album-1/900/600",
    caption: "🌸 <b>Первый кадр</b>\n\nАльбом приходит одним сообщением.",
  },
  {
    url: "https://picsum.photos/seed/gomo6-album-2/900/600",
    caption: "🏔 <i>Второй кадр</i>",
  },
  {
    url: "https://picsum.photos/seed/gomo6-album-3/900/600",
    caption: "🌊 Третий кадр",
  },
];

const taskState = {
  table: true,
  buttons: true,
  interactive: false,
};

function replyKeyboard() {
  return {
    reply_keyboard: [
      [{ text: "🎨 Rich-пост" }, { text: "🔄 Rich v2" }],
      [{ text: "📝 Draft" }, { text: "🧮 Math" }],
      [{ text: "📎 Rich-медиа" }, { text: "🎬 Стрим" }],
      [{ text: "⌨️ Клавиатуры" }, { text: "✅ Задачи" }],
      [{ text: "📊 Таблица" }, { text: "🖼 Галерея" }],
      [{ text: "🎛 Кнопки" }, { text: "🎬 Альбом" }],
      [{ text: "🕒 Время" }, { text: "❓ Помощь" }],
    ],
    resize_keyboard: true,
  };
}

function welcomeInline() {
  return {
    inline_keyboard: [
      [
        { text: "🎨 Rich-пост", callback_data: "demo:rich" },
        { text: "📚 Помощь", callback_data: "demo:help" },
      ],
      [
        { text: "🎬 Альбом", callback_data: "demo:album" },
        { text: "🔎 Инлайн", switch_inline_query_current_chat: "привет" },
      ],
    ],
  };
}

async function sendWelcome(chatId: string, replyTo?: string) {
  const emojiLine = emojiId ? " · кастомные эмодзи [e:" + emojiId + "]" : "";
  const markdown = [
    "# 👋 Привет! Я Demo Echo Bot",
    "",
    "Показываю, что умеют боты **Gomo6**: rich-сообщения, кнопки, стикеры, кастомные эмодзи, альбомы и `entities`" + emojiLine + ".",
    "",
    "## Что попробовать",
    "- **🎨 Rich-пост** — заголовки, списки, таблица, код и картинка",
    "- **✅ Задачи** — интерактивный чек-лист с кнопкой",
    "- **📊 Таблица** — rich-таблица и цитата с автором",
    "- **🖼 Галерея** — несколько изображений одним блоком",
    "- **🎛 Кнопки** — все стили и действия кнопок в теле",
    "- **🎬 Альбом** — медиа-группа из трёх фото",
    "- **🃏 Блэкджек** — игра в 21 на дропсы с живой картинкой стола",
    "- **🔄 Rich v2** — редактирование rich-сообщения на месте, `math`, документы в rich",
    "- **📝 Draft-стриминг** — черновики с кнопкой «Стоп» и апдейтом `message_generation_stopped`",
    "- **⌨️ Клавиатуры** — `copy_text`, стили/disabled/deep-link кнопки, `force_reply`, `request_user`, `one_time_keyboard`",
    "- **🔎 Inline 2.0** — `@username` в поле ввода: article, rich, фото, видео, документ, стикер + `switch_pm`",
    "- **🚀 Web Apps** — мини-приложение в чате: тема, `MainButton`/`BackButton`, `sendData` → `web_app_data`",
    "",
    "> Нажми кнопку **клавиатуры бота** слева от эмодзи в строке ввода — она откроет кнопки вместо системной клавиатуры.",
    "",
    "Можно просто написать текст — верну эхом. Отправь стикер — пришлю его обратно. Полный список — /help.",
  ].join("\n");
  await bot.sendRichMessage({
    chat_id: chatId,
    rich_message: { markdown },
    reply_to_message_id: replyTo,
    reply_markup: replyKeyboard(),
  });
}

async function sendHelp(chatId: string, replyTo?: string) {
  const markdown = [
    "# 📚 Команды Demo Echo Bot",
    "",
    "| Команда | Что показывает |",
    "|---|---|",
    "| `/start` | Приветствие и клавиатура бота |",
    "| `/rich` | Rich-пост из Markdown |",
    "| `/richv2` | Редактируемый rich-пост: обновление на месте, `rich_message` в update |",
    "| `/math` | LaTeX-формулы (`language: \"math\"`, Markdown `$$…$$`) |",
    "| `/richmedia` | Фото + загруженный документ внутри rich (`rich_message.media`, `g6://…`) |",
    "| `/draft` | Стриминг текстового черновика (`sendMessageDraft`) |",
    "| `/stream` | Стриминг rich-черновика с кнопкой «Стоп» (`can_stop`) |",
    "| `/keyboard` | Inline-кнопки: copy_text, стили, disabled, deep-link |",
    "| `/force` | `force_reply` + `input_field_placeholder` |",
    "| `/request` | Reply-кнопка `request_user` + `one_time_keyboard` |",
    "| `/webapp` | Мини-приложение Web App (кнопка в сообщении и menu button) + `sendData` |",
    "| `/tasks` | Чек-лист с интерактивной кнопкой |",
    "| `/table` | Таблица и цитата с автором |",
    "| `/gallery` | Галерея изображений |",
    "| `/html` | Rich-пост из HTML |",
    "| `/buttons` | Все стили кнопок в теле |",
    "| `/album` | Альбом из трёх фото |",
    "| `/blackjack` | Игра в 21 на дропсы (ставка → оплата → карты) |",
    "| `/photo` | Фото с HTML-подписью |",
    "| `/sticker` | Стикер из каталога |",
    "| `/emoji` | Кастомный эмодзи через entities |",
    "| `/entities` | Форматирование через entities |",
    "| `/time` | Время сервера |",
    "| `/hide` | Убрать клавиатуру бота |",
    "",
    "> Reply-кнопки внизу экрана просто отправляют свой текст как сообщение — бот распознаёт их и запускает нужный раздел.",
  ].join("\n");
  await bot.sendRichMessage({
    chat_id: chatId,
    rich_message: { markdown },
    reply_to_message_id: replyTo,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🎨 Rich-пост", callback_data: "demo:rich" },
          { text: "🎬 Альбом", callback_data: "demo:album" },
        ],
        [{ text: "⌨️ Показать клавиатуру", callback_data: "demo:showkb" }],
      ],
    },
  });
}

async function sendRichPost(chatId: string, replyTo?: string) {
  const emojiPart = emojiId ? " · кастомный эмодзи [e:" + emojiId + "]" : "";
  const markdown = [
    "# 🎨 Rich-пост",
    "## Заголовок второго уровня",
    "Привет, **мир**! Здесь _курсив_, __жирный__, ~~зачёркнуто~~, ==маркер==, ||спойлер|| и `inline-код`." + emojiPart,
    "",
    "Ссылка: [Gomo6](https://gomo6.wtf) — всё безопасно, только `http(s)`.",
    "",
    "### Чек-лист",
    "- [x] Заголовки, абзацы и списки",
    "- [x] Таблица, цитата и блок кода",
    "- [ ] Нажать кнопку в теле сообщения",
    "",
    "### Нумерованный список",
    "1. Markdown",
    "2. HTML",
    "3. Blocks",
    "",
    "> Упрощённый аналог Telegram Rich Messages — один пост вместо десяти сообщений.",
    "> Вторая строка цитаты.",
    "",
    "```ts",
    'await ctx.replyWithRichMessage({ markdown: "# Привет, **мир**!" });',
    "```",
    "",
    "| Возможность | Поддержка |",
    "|---|---|",
    "| Markdown | ✅ |",
    "| HTML | ✅ |",
    "| Blocks | ✅ |",
    "",
    "---",
    "",
    '![Пример картинки](https://picsum.photos/seed/gomo6-rich/900/480 "Rich-изображение с подписью")',
    "",
    '<g6-button-row align="center">',
    '  <g6-button type="callback_data" style="success" data="demo:like">👍 Нравится</g6-button>',
    '  <g6-button type="copy_text" style="link" text="GOMO6-RICH">📋 Скопировать код</g6-button>',
    '  <g6-button type="url" style="primary" url="https://gomo6.wtf">🌐 Сайт</g6-button>',
    "</g6-button-row>",
  ].join("\n");
  await bot.sendRichMessage({
    chat_id: chatId,
    rich_message: { markdown },
    reply_to_message_id: replyTo,
  });
}

async function sendTasks(chatId: string, replyTo?: string) {
  const items = [
    { text: "Заголовки, абзацы, списки", checked: true },
    { text: "Таблица [b]и[/b] цитата", checked: taskState.table },
    { text: "Кнопки внутри тела", checked: taskState.buttons },
    { text: "Интерактивный чек-лист", checked: taskState.interactive },
  ];
  await bot.sendRichMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    rich_message: {
      blocks: [
        { type: "heading", level: 2, text: "✅ Интерактивный чек-лист" },
        {
          type: "paragraph",
          text: "Этот пост собран из [b]blocks[/b]. Нажми кнопку — бот пришлёт обновлённый чек-лист.",
        },
        { type: "list", items },
        { type: "quote", text: "Rich-сообщения нельзя редактировать, поэтому бот присылает новую версию.", author: "Gomo6 Rich Messages" },
        { type: "divider" },
        {
          type: "buttons",
          align: "center",
          buttons: [
            { text: "🔁 Переключить пункт", callback_data: "task:toggle", style: "primary" },
            { text: "✅ Отметить всё", callback_data: "task:all", style: "success" },
            { text: "📋 Код", copy_text: "task:toggle", style: "link" },
          ],
        },
      ],
    },
  });
}

async function sendTablePost(chatId: string, replyTo?: string) {
  await bot.sendRichMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    rich_message: {
      blocks: [
        { type: "heading", level: 2, text: "📊 Таблица возможностей" },
        {
          type: "table",
          header: ["Формат", "Когда использовать", "Наличие кнопок"],
          rows: [
            ["[b]Markdown[/b]", "Быстрые посты и новости", "через `<g6-button-row>`"],
            ["[i]HTML[/i]", "Точная разметка и блоки", "через `<g6-button-row>`"],
            ["[mark]blocks[/mark]", "Полный контроль структуры", "блок `buttons`"],
          ],
        },
        { type: "quote", text: "Таблицы поддерживают до 8 колонок и 50 строк.", author: "Лимиты Rich Messages" },
        {
          type: "buttons",
          align: "left",
          buttons: [
            { text: "🖼 Галерея", callback_data: "demo:gallery", style: "success" },
            { text: "🎨 Rich-пост", callback_data: "demo:rich" },
          ],
        },
      ],
    },
  });
}

async function sendGallery(chatId: string, replyTo?: string) {
  await bot.sendRichMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    rich_message: {
      blocks: [
        { type: "heading", level: 2, text: "🖼 Галерея" },
        { type: "paragraph", text: "Четыре изображения в одном rich-блоке `gallery`." },
        {
          type: "gallery",
          images: [
            { url: "https://picsum.photos/seed/gomo6-g1/800/600", caption: "Первый кадр", credit: "picsum" },
            { url: "https://picsum.photos/seed/gomo6-g2/800/600", caption: "Второй кадр", credit: "picsum" },
            { url: "https://picsum.photos/seed/gomo6-g3/800/600", caption: "Третий кадр", credit: "picsum" },
            { url: "https://picsum.photos/seed/gomo6-g4/800/600", caption: "Четвёртый кадр", credit: "picsum" },
          ],
        },
        {
          type: "buttons",
          align: "center",
          buttons: [
            { text: "🎬 Альбом", callback_data: "demo:album", style: "primary" },
            { text: "🕒 Время", callback_data: "demo:time", style: "link" },
          ],
        },
      ],
    },
  });
}

async function sendHtmlPost(chatId: string, replyTo?: string) {
  const html = [
    '<h2>🧩 Rich-пост из HTML</h2>',
    '<p>Текст <b>жирный</b>, <i>курсив</i>, <u>подчёркнутый</u>, <s>зачёркнутый</s>, <mark>маркер</mark>, <code>код</code>, <sub>sub</sub><sup>sup</sup>, <g6-spoiler>спойлер</g6-spoiler>, <a href="https://gomo6.wtf">ссылка</a>.</p>',
    '<ul><li>список</li><li><input type="checkbox" checked>готово</li><li><input type="checkbox">в работе</li></ul>',
    '<blockquote>HTML-цитата с автором<cite>Demo Echo Bot</cite></blockquote>',
    '<pre><code class="language-python">print("Hello, Gomo6!")</code></pre>',
    '<hr/>',
    '<figure><img src="https://picsum.photos/seed/gomo6-html/900/450"/><figcaption>Figure с подписью<cite>picsum</cite></figcaption></figure>',
    '<table><tr><th>Тег</th><th>Результат</th></tr><tr><td>&lt;b&gt;</td><td><b>жирный</b></td></tr><tr><td>&lt;mark&gt;</td><td><mark>маркер</mark></td></tr></table>',
    '<g6-button-row align="center">',
    '  <g6-button type="callback_data" style="success" data="demo:html">🧩 HTML работает</g6-button>',
    '  <g6-button type="url" style="link" url="https://gomo6.wtf">🌐 Gomo6</g6-button>',
    '</g6-button-row>',
  ].join("\n");
  await bot.sendRichMessage({
    chat_id: chatId,
    rich_message: { html },
    reply_to_message_id: replyTo,
  });
}

async function sendButtonsPost(chatId: string, replyTo?: string) {
  await bot.sendRichMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    rich_message: {
      blocks: [
        { type: "heading", level: 2, text: "🎛 Кнопки в теле сообщения" },
        {
          type: "paragraph",
          text: "Одно действие на кнопку: [code]url[/code], [code]callback_data[/code], [code]copy_text[/code] или [code]switch_inline_query[/code]. Стили: primary, success, danger, link.",
        },
        {
          type: "buttons",
          align: "center",
          buttons: [
            { text: "Primary", callback_data: "btn:primary", style: "primary" },
            { text: "Success", callback_data: "btn:success", style: "success" },
            { text: "Danger", callback_data: "btn:danger", style: "danger" },
            { text: "Link", url: "https://example.com", style: "link" },
          ],
        },
        {
          type: "buttons",
          align: "left",
          buttons: [
            { text: "📋 Скопировать промокод", copy_text: "GOMO6-BOT-DEMO" },
            { text: "🔎 Инлайн-запрос", switch_inline_query: "демо" },
            { text: "Недоступно", disabled: true },
          ],
        },
        { type: "list", ordered: true, items: [{ text: "Нажми [b]Primary[/b], [b]Success[/b] или [b]Danger[/b] — увидишь ответ во всплывашке." }, { text: "Кнопка [b]Link[/b] откроет сайт." }, { text: "[b]Disabled[/b] не реагирует на нажатия." }] },
      ],
    },
  });
}

async function sendAlbum(chatId: string, replyTo?: string) {
  await bot.sendMediaGroup({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    media: PHOTOS.map((p) => ({ type: "photo", media: p.url, caption: p.caption, parse_mode: "HTML" })),
    reply_markup: {
      inline_keyboard: [[
        { text: "🖼 Rich-галерея", callback_data: "demo:gallery" },
        { text: "🎨 Rich-пост", callback_data: "demo:rich" },
      ]],
    },
  });
}

async function sendSinglePhoto(chatId: string, replyTo?: string) {
  await bot.sendPhoto({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    photo: "https://picsum.photos/seed/gomo6-photo/900/600",
    caption: "<b>Фото</b> с HTML-подписью, <i>курсивом</i> и <g6-spoiler>спойлером</g6-spoiler>.",
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[
        { text: "👍 Классно", callback_data: "photo:like" },
        { text: "🎬 Альбом", callback_data: "demo:album" },
      ]],
    },
  });
}

async function sendStickerDemo(chatId: string, replyTo?: string) {
  if (!stickerId) {
    await bot.sendMessage({
      chat_id: chatId,
      text: "В каталоге нет стикеров, но можно прислать стикер боту — я верну его обратно.",
      reply_to_message_id: replyTo,
    });
    return;
  }
  await bot.sendSticker({ chat_id: chatId, reply_to_message_id: replyTo, sticker: stickerId });
}

async function sendCustomEmojiDemo(chatId: string, replyTo?: string) {
  if (!emojiId) {
    await bot.sendMessage({
      chat_id: chatId,
      text: "Кастомных эмодзи не нашлось. Но можно прислать эмодзи в тексте — токен [e:id] вернётся в эхе.",
      reply_to_message_id: replyTo,
    });
    return;
  }
  const text = "Смотри, кастомный эмодзи: 😺";
  const at = text.indexOf("😺");
  await bot.sendMessage({
    chat_id: chatId,
    text,
    reply_to_message_id: replyTo,
    entities: [
      { type: "bold", offset: 0, length: "Смотри".length },
      { type: "custom_emoji", offset: at, length: "😺".length, id: emojiId },
    ],
  });
}

async function sendEntitiesDemo(chatId: string, replyTo?: string) {
  const text = "Жирный, курсив, подчёркнутый, зачёркнутый, спойлер, ссылка и код.";
  const add = (type: string, word: string, extra: Record<string, unknown> = {}): MessageEntity | null => {
    const offset = text.indexOf(word);
    if (offset >= 0) return { type, offset, length: word.length, ...extra } as MessageEntity;
    return null;
  };
  const entities = [
    add("bold", "Жирный"),
    add("italic", "курсив"),
    add("underline", "подчёркнутый"),
    add("strikethrough", "зачёркнутый"),
    add("spoiler", "спойлер"),
    add("text_link", "ссылка", { url: "https://gomo6.wtf" }),
    add("code", "код"),
  ].filter((e): e is MessageEntity => e !== null);
  await bot.sendMessage({
    chat_id: chatId,
    text,
    reply_to_message_id: replyTo,
    entities,
  });
}

async function sendTime(chatId: string, replyTo?: string) {
  const now = new Date();
  const markdown = [
    "## 🕒 Время сервера",
    "",
    "```text",
    now.toISOString(),
    "```",
    "",
    "Локально: **" + now.toLocaleString("ru-RU") + "**",
    "",
    "Нажми кнопку, чтобы запросить свежее время.",
    "",
    '<g6-button-row align="center"><g6-button type="callback_data" style="primary" data="demo:time">🔄 Обновить</g6-button><g6-button type="callback_data" style="success" data="demo:rich">🎨 Rich-пост</g6-button></g6-button-row>',
  ].join("\n");
  await bot.sendRichMessage({
    chat_id: chatId,
    rich_message: { markdown },
    reply_to_message_id: replyTo,
  });
}

function editableRichMarkdown(version: number) {
  return [
    `# 🔄 Rich-пост v2 (v${version})`,
    "",
    "Это сообщение **редактируется на месте** через `editMessageText` с `rich_message` — без отправки нового.",
    "",
    "Бот получил `callback_query.message.rich_message` и `reply_markup` — нажми «Что видит бот», чтобы проверить.",
    "",
    "| Возможность | Статус |",
    "|---|---|",
    "| Редактирование rich | ✅ |",
    "| Канонический `rich_message` в апдейте | ✅ |",
    "| Кнопки в теле | ✅ |",
    "",
    `> Ревизия: ${version}`,
    "",
    '<g6-button-row align="center">',
    '<g6-button type="callback_data" style="primary" data="rich:refresh">✏️ Обновить на месте</g6-button>',
    '<g6-button type="callback_data" style="success" data="rich:info">🔍 Что видит бот</g6-button>',
    '<g6-button type="copy_text" style="link" text="GOMO6-RICH-V2">📋 Скопировать</g6-button>',
    "</g6-button-row>",
  ].join("\n");
}

async function sendRichEditable(chatId: string, replyTo?: string) {
  await bot.sendRichMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    rich_message: { markdown: editableRichMarkdown(1) },
    // reply_markup приходит в callback_query.message.reply_markup и сохраняется
    // после editRich (правка контента не сбрасывает клавиатуру).
    reply_markup: {
      inline_keyboard: [[{ text: "⌨️ reply_markup сохранён", callback_data: "rich:markup" }]],
    },
  });
}

async function sendMathPost(chatId: string, replyTo?: string) {
  await bot.sendRichMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    rich_message: {
      blocks: [
        { type: "heading", level: 2, text: "🧮 Math-рендер" },
        { type: "paragraph", text: "Квадратное уравнение — блок [code]code[/code] с [code]language: \"math\"[/code]:" },
        {
          type: "code",
          language: "math",
          text: "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
        },
        { type: "paragraph", text: "Сумма и предел:" },
        {
          type: "code",
          language: "math",
          text: "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2} \\quad \\lim_{x \\to \\infty} \\frac{1}{x} = 0",
        },
        { type: "paragraph", text: "То же из Markdown через [code]$$…$$[/code]:" },
        { type: "code", language: "math", text: "e^{i\\pi} + 1 = 0" },
        {
          type: "buttons",
          align: "center",
          buttons: [
            { text: "📎 Rich-медиа", callback_data: "demo:richmedia", style: "success" },
          ],
        },
      ],
    },
  });
}

async function sendRichMediaPost(chatId: string, replyTo?: string) {
  const report = new Blob(
    ["Gomo6 Demo Echo Bot — rich media документ\n\nЗагружен ботом через rich_message.media (attach://).\n"],
    { type: "text/plain" },
  );
  await bot.sendRichMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    rich_message: {
      blocks: [
        { type: "heading", level: 2, text: "📎 Медиа внутри rich" },
        {
          type: "paragraph",
          text: "Фото и документ описаны в [code]rich_message.media[/code] и вставлены ссылками [code]g6://photo?id=…[/code] / [code]g6://document?id=…[/code].",
        },
        { type: "image", url: "g6://photo?id=pic", caption: "Фото из media", credit: "picsum" },
        {
          type: "document",
          url: "g6://document?id=doc",
          name: "demo-report.txt",
          mime: "text/plain",
          caption: "Документ загружен ботом (Blob → attach://)",
        },
        {
          type: "buttons",
          align: "center",
          buttons: [
            { text: "🧮 Math", callback_data: "demo:math", style: "primary" },
            { text: "🎬 Стрим", callback_data: "demo:stream", style: "success" },
          ],
        },
      ],
      media: [
        { id: "pic", type: "photo", media: "https://picsum.photos/seed/gomo6-rich-media/900/500" },
        { id: "doc", type: "document", media: report, name: "demo-report.txt", mime: "text/plain" },
      ],
    },
  });
}

async function sendDraftDemo(chatId: string, replyTo?: string) {
  const draftId = `text-${Date.now()}`;
  const finalText =
    "Это финальный ответ, который был виден прямо в черновике. Черновик не сохраняется " +
    "в истории: когда бот отправляет готовое сообщение, оно просто заменяет его без скачков.";
  const words = finalText.split(" ");
  let shown = "";
  for (let i = 0; i < words.length; i += 1) {
    shown = shown ? `${shown} ${words[i]}` : words[i];
    if (i % 2 === 0 || i === words.length - 1) {
      await bot.sendMessageDraft({ chat_id: chatId, draft_id: draftId, text: shown, reply_to_message_id: replyTo });
      await sleep(50);
    }
  }
  await bot.sendMessage({
    chat_id: chatId,
    text: finalText,
    reply_to_message_id: replyTo,
  });
}

async function sendStreamDemo(chatId: string, replyTo?: string) {
  const draftId = `rich-${Date.now()}`;
  const key = `${chatId}:${draftId}`;
  activeStreams.set(key, true);
  try {
    // Как в Telegram: сначала пустой пузырь «Думает…», затем текст печатается
    // прямо в обычном пузыре сообщения и в конце заменяется финальным rich.
    await bot.sendRichMessageDraft({
      chat_id: chatId,
      draft_id: draftId,
      can_stop: true,
      reply_to_message_id: replyTo,
      rich_message: { blocks: [{ type: "thinking" }] },
    });
    await sleep(600);
    const answer =
      "Если постоянно ускоряться, время для путешественника замедляется относительно " +
      "внешней вселенной. Чем ближе скорость к скорости света, тем сильнее эффект: " +
      "далёкие звёзды становятся достижимыми за одну человеческую жизнь. " +
      "Это и есть релятивистское замедление времени — оно работает как сложный процент: " +
      "небольшая разница в скорости на длинном пути превращается в огромную разницу во времени.";
    const words = answer.split(" ");
    let shown = "";
    for (let i = 0; i < words.length; i += 1) {
      if (!activeStreams.get(key)) return;
      shown = shown ? `${shown} ${words[i]}` : words[i];
      if (i % 2 === 0 || i === words.length - 1) {
        await bot.sendRichMessageDraft({
          chat_id: chatId,
          draft_id: draftId,
          can_stop: true,
          reply_to_message_id: replyTo,
          rich_message: { blocks: [{ type: "paragraph", text: shown }] },
        });
        await sleep(90);
      }
    }
    if (!activeStreams.get(key)) return;
    // Та же разметка и тот же текст, что в последнем черновике: стрим просто
    // фиксируется как обычное сообщение без «Ответ готов» и кнопок.
    await bot.sendRichMessage({
      chat_id: chatId,
      reply_to_message_id: replyTo,
      rich_message: { blocks: [{ type: "paragraph", text: answer }] },
    });
  } finally {
    activeStreams.delete(key);
  }
}

async function sendKeyboardsDemo(chatId: string, replyTo?: string) {
  await bot.sendMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    parse_mode: "HTML",
    text: "<b>⌨️ Inline-клавиатура v2</b>\n\nКнопки: стили <code>primary/success/danger/link</code>, <code>copy_text</code>, <code>disabled</code> и deep-link на <code>/messages</code>.",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "Primary", callback_data: "kb:primary", style: "primary" },
          { text: "Success", callback_data: "kb:success", style: "success" },
        ],
        [
          { text: "Danger", callback_data: "kb:danger", style: "danger" },
          { text: "🌐 Сайт", url: "https://gomo6.wtf", style: "link" },
        ],
        [
          { text: "📋 Скопировать", copy_text: "GOMO6-KEYS-V2" },
          { text: "⛔ Недоступно", disabled: true },
        ],
        [{ text: "🔗 Deep-link: /messages", url: "/messages" }],
      ],
    },
  });
}

async function sendForceReplyDemo(chatId: string, replyTo?: string) {
  await bot.sendMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    parse_mode: "HTML",
    text: "<b>✍️ force_reply</b>\n\nВ поле ввода появился плейсхолдер — напиши ответ, и я верну его эхом.",
    reply_markup: { force_reply: true, input_field_placeholder: "Напиши ответ боту…" },
  });
}

async function sendRequestUserDemo(chatId: string, replyTo?: string) {
  await bot.sendMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    parse_mode: "HTML",
    text: "<b>👤 request_user + one_time_keyboard</b>\n\nНажми кнопку «Выбрать пользователя» на клавиатуре бота — откроется поиск пользователей. После выбора придёт сообщение с <code>users_shared</code>, а клавиатура исчезнет (one-time).",
    reply_markup: {
      reply_keyboard: [[
        { text: "👤 Выбрать пользователя", request_user: { request_id: "echo-user-1" } },
        { text: "🎨 Rich-пост" },
      ]],
      resize_keyboard: true,
      one_time_keyboard: true,
      input_field_placeholder: "Выбери действие…",
    },
  });
}

async function sendWebAppDemo(chatId: string, replyTo?: string) {
  // Create a pending Drops payment for the demo invoice inside the Web App.
  let appUrl = webAppUrl;
  let paymentId = "";
  const amount = 5;
  try {
    const payment = await bot.createDropsPayment({
      chat_id: chatId,
      amount,
      description: `Демо-покупка в Web App (${amount} дропсов)`,
      payload: { source: "webapp-demo" },
      idempotency_key: `webapp-demo:${chatId}:${Date.now()}`,
      expires_in: 900,
    });
    paymentId = payment.id;
    const u = new URL(webAppUrl);
    u.searchParams.set("pay", paymentId);
    u.searchParams.set("amount", String(amount));
    appUrl = u.toString();
  } catch (err) {
    console.error("[demo-bot] createDropsPayment for webapp failed:", (err as Error).message);
  }
  // Menu button (composer) + inline button both open the same Mini App.
  try {
    await bot.setChatMenuButton({
      menu_button: {
        type: "web_app",
        text: "🚀 Web App",
        web_app: { url: appUrl },
      },
    });
  } catch (err) {
    console.error("[demo-bot] setChatMenuButton web_app failed:", (err as Error).message);
  }
  await bot.sendMessage({
    chat_id: chatId,
    reply_to_message_id: replyTo,
    parse_mode: "HTML",
    text: [
      "<b>🚀 Gomo6 Web App</b>",
      "",
      "Открой мини-приложение кнопкой ниже или кнопкой <b>🚀 Web App</b> у поля ввода.",
      "",
      "Внутри: тема Gomo6, <code>MainButton</code>, <code>BackButton</code>, отправка данных через <code>Telegram.WebApp.sendData()</code> и <b>оплата дропсами</b> через <code>openDropsPayment()</code> / <code>openInvoice()</code>.",
      ...(paymentId ? ["", `Счёт на <b>${amount}</b> дропсов уже создан — кнопка оплаты внутри приложения.`] : []),
    ].join("\n"),
    reply_markup: {
      inline_keyboard: [[
        { text: "🚀 Открыть Web App", web_app: { url: appUrl } },
      ]],
    },
  });
}

async function sendHideKeyboard(chatId: string, replyTo?: string) {
  await bot.sendMessage({
    chat_id: chatId,
    text: "Клавиатура бота скрыта. Вернуть — /start или /show.",
    reply_to_message_id: replyTo,
    reply_markup: { remove_keyboard: true },
  });
}

// ── Commands ────────────────────────────────────────────────────────────────

bot.command("start", async (ctx) => {
  await sendWelcome(ctx.chatId, ctx.messageId);
});
bot.command("show", async (ctx) => {
  await sendWelcome(ctx.chatId, ctx.messageId);
});
bot.command("help", async (ctx) => {
  await sendHelp(ctx.chatId, ctx.messageId);
});
bot.command("rich", async (ctx) => {
  await sendRichPost(ctx.chatId, ctx.messageId);
});
bot.command("richv2", async (ctx) => {
  await sendRichEditable(ctx.chatId, ctx.messageId);
});
bot.command("math", async (ctx) => {
  await sendMathPost(ctx.chatId, ctx.messageId);
});
bot.command("richmedia", async (ctx) => {
  try {
    await sendRichMediaPost(ctx.chatId, ctx.messageId);
  } catch (err) {
    await ctx.reply("Не удалось отправить rich-медиа: " + (err as Error).message);
  }
});
bot.command("draft", async (ctx) => {
  await sendDraftDemo(ctx.chatId, ctx.messageId);
});
bot.command("stream", async (ctx) => {
  void sendStreamDemo(ctx.chatId, ctx.messageId);
});
bot.command("keyboard", async (ctx) => {
  await sendKeyboardsDemo(ctx.chatId, ctx.messageId);
});
bot.command("force", async (ctx) => {
  await sendForceReplyDemo(ctx.chatId, ctx.messageId);
});
bot.command("request", async (ctx) => {
  await sendRequestUserDemo(ctx.chatId, ctx.messageId);
});
bot.command("webapp", async (ctx) => {
  await sendWebAppDemo(ctx.chatId, ctx.messageId);
});
bot.command("tasks", async (ctx) => {
  await sendTasks(ctx.chatId, ctx.messageId);
});
bot.command("table", async (ctx) => {
  await sendTablePost(ctx.chatId, ctx.messageId);
});
bot.command("gallery", async (ctx) => {
  await sendGallery(ctx.chatId, ctx.messageId);
});
bot.command("html", async (ctx) => {
  await sendHtmlPost(ctx.chatId, ctx.messageId);
});
bot.command("buttons", async (ctx) => {
  await sendButtonsPost(ctx.chatId, ctx.messageId);
});
bot.command("album", async (ctx) => {
  try {
    await sendAlbum(ctx.chatId, ctx.messageId);
  } catch (err) {
    await ctx.reply("Не удалось собрать альбом: " + (err as Error).message);
  }
});
bot.command("photo", async (ctx) => {
  try {
    await sendSinglePhoto(ctx.chatId, ctx.messageId);
  } catch (err) {
    await ctx.reply("Не удалось отправить фото: " + (err as Error).message);
  }
});
bot.command("sticker", async (ctx) => {
  await sendStickerDemo(ctx.chatId, ctx.messageId);
});
bot.command("emoji", async (ctx) => {
  await sendCustomEmojiDemo(ctx.chatId, ctx.messageId);
});
bot.command("entities", async (ctx) => {
  await sendEntitiesDemo(ctx.chatId, ctx.messageId);
});
bot.command("entity", async (ctx) => {
  await sendEntitiesDemo(ctx.chatId, ctx.messageId);
});
bot.command("time", async (ctx) => {
  await sendTime(ctx.chatId, ctx.messageId);
});
bot.command("blackjack", async (ctx) => {
  try {
    await blackjack.startBet(ctx.chatId, ctx.from.id, ctx.messageId);
  } catch (err) {
    await ctx.reply("Не удалось начать игру: " + (err as Error).message);
  }
});
bot.command("bj", async (ctx) => {
  try {
    await blackjack.startBet(ctx.chatId, ctx.from.id, ctx.messageId);
  } catch (err) {
    await ctx.reply("Не удалось начать игру: " + (err as Error).message);
  }
});
bot.command("hide", async (ctx) => {
  await sendHideKeyboard(ctx.chatId, ctx.messageId);
});
bot.command("echo", async (ctx) => {
  await ctx.reply(ctx.args || "Напиши текст после /echo");
});

// Reply-keyboard buttons send their label as a normal message.
const BUTTON_ACTIONS: Record<string, (chatId: string, replyTo?: string, userId?: string) => Promise<void>> = {
  "🃏 Блэкджек": async (chatId, replyTo, userId) => {
    await blackjack.startBet(chatId, userId || "", replyTo);
  },
  "🎨 Rich-пост": sendRichPost,
  "🔄 Rich v2": sendRichEditable,
  "📝 Draft": sendDraftDemo,
  "🧮 Math": sendMathPost,
  "📎 Rich-медиа": sendRichMediaPost,
  "🎬 Стрим": (chatId, replyTo) => {
    void sendStreamDemo(chatId, replyTo);
    return Promise.resolve();
  },
  "⌨️ Клавиатуры": sendKeyboardsDemo,
  "✅ Задачи": sendTasks,
  "📊 Таблица": sendTablePost,
  "🖼 Галерея": sendGallery,
  "🎛 Кнопки": sendButtonsPost,
  "🎬 Альбом": sendAlbum,
  "🕒 Время": sendTime,
  "❓ Помощь": sendHelp,
};

bot.on("message", async (ctx) => {
  if (ctx.command) return;
  if (ctx.usersShared?.users?.length) {
    const user = ctx.usersShared.users[0];
    await ctx.reply(
      `Получил users_shared: @${user.username ?? user.id} (id ${user.id}, request_id ${ctx.usersShared.request_id ?? "—"}).`,
    );
    return;
  }
  if (ctx.webAppData) {
    let parsed: unknown = ctx.webAppData.data;
    try { parsed = JSON.parse(ctx.webAppData.data); } catch { /* plain string */ }
    await ctx.send(
      `Получил web_app_data (кнопка «${ctx.webAppData.button_text || "Web App"}»): ` + JSON.stringify(parsed),
    );
    return;
  }
  const action = BUTTON_ACTIONS[ctx.text.trim()];
  if (action) {
    try {
      await action(ctx.chatId, ctx.messageId, ctx.from.id);
    } catch (err) {
      await ctx.reply("Ошибка демо-команды: " + (err as Error).message);
    }
    return;
  }
  if (ctx.sticker) {
    await ctx.replyWithSticker(ctx.sticker.id);
    await ctx.reply("Это был стикер «" + (ctx.sticker.name || ctx.sticker.id) + "» — вернул его обратно.");
    return;
  }
  if (!ctx.text) {
    if (ctx.attachments.length > 0) {
      await ctx.reply("Получил вложение (" + ctx.attachments.length + " шт.) — эхо работает для текста и стикеров.");
    }
    return;
  }
  await ctx.sendChatAction("typing");
  await ctx.reply("Эхо: " + ctx.text);
});

bot.on("callback_query", async (ctx) => {
  const data = ctx.data || "";
  try {
    if (await blackjack.handleCallback(ctx)) return;
  } catch (err) {
    console.error("[blackjack] callback error:", (err as Error).message);
    try {
      await ctx.answer("Ошибка игры: " + (err as Error).message, { show_alert: true });
    } catch {
      /* already answered */
    }
    return;
  }
  if (data === "link") {
    await ctx.answer("Открываем example.com", { url: "https://example.com" });
    return;
  }
  if (data === "demo:rich") {
    await ctx.answer("Открываю rich-пост ✨");
    await sendRichPost(ctx.chatId);
    return;
  }
  if (data === "rich:refresh") {
    await ctx.answer("Обновляю rich на месте ✏️");
    await ctx.editRich({
      markdown: editableRichMarkdown(2 + Math.floor(Math.random() * 1000)),
    });
    return;
  }
  if (data === "rich:info") {
    const doc = ctx.richMessage;
    const blocks = doc?.blocks?.length ?? 0;
    const bodyButtons = (doc?.blocks ?? [])
      .filter((block) => block.type === "buttons")
      .reduce((sum, block) => sum + ((block as { buttons?: unknown[] }).buttons?.length ?? 0), 0);
    const markup = ctx.replyMarkup?.inline_keyboard?.flat().length ?? 0;
    await ctx.answer(
      `callback_query.message: rich_message — блоков ${blocks}, body-кнопок ${bodyButtons}; reply_markup — inline-кнопок ${markup}.`,
      { show_alert: true },
    );
    return;
  }
  if (data === "rich:markup") {
    await ctx.answer("reply_markup из callback_query.message работает ✅");
    return;
  }
  if (data === "demo:richv2") {
    await ctx.answer("Rich v2 ✨");
    await sendRichEditable(ctx.chatId);
    return;
  }
  if (data === "demo:math") {
    await ctx.answer("Math 🧮");
    await sendMathPost(ctx.chatId);
    return;
  }
  if (data === "demo:richmedia") {
    await ctx.answer("Rich-медиа 📎");
    await sendRichMediaPost(ctx.chatId);
    return;
  }
  if (data === "demo:stream") {
    await ctx.answer("Запускаю стрим ⚡");
    void sendStreamDemo(ctx.chatId);
    return;
  }
  if (data.startsWith("kb:")) {
    await ctx.answer("Нажата кнопка: " + data.slice(3));
    return;
  }
  if (data === "demo:html") {
    await ctx.answer("HTML-пост собран сервером 🧩");
    await sendHtmlPost(ctx.chatId);
    return;
  }
  if (data === "demo:help") {
    await ctx.answer("Помощь 📚");
    await sendHelp(ctx.chatId);
    return;
  }
  if (data === "demo:gallery") {
    await ctx.answer("Галерея 🖼");
    await sendGallery(ctx.chatId);
    return;
  }
  if (data === "demo:album") {
    await ctx.answer("Собираю альбом 🎬");
    try {
      await sendAlbum(ctx.chatId);
    } catch (err) {
      await ctx.reply("Не удалось собрать альбом: " + (err as Error).message);
    }
    return;
  }
  if (data === "demo:time") {
    await ctx.answer("Обновляю время 🕒");
    await sendTime(ctx.chatId);
    return;
  }
  if (data === "demo:showkb") {
    await ctx.answer("Клавиатура показана ⌨️");
    await sendWelcome(ctx.chatId);
    return;
  }
  if (data === "demo:like") {
    await ctx.answer("Спасибо! ❤️");
    return;
  }
  if (data === "task:toggle") {
    taskState.interactive = !taskState.interactive;
    await ctx.answer(taskState.interactive ? "Пункт отмечен ✅" : "Пункт снят");
    await sendTasks(ctx.chatId);
    return;
  }
  if (data === "task:all") {
    taskState.table = true;
    taskState.buttons = true;
    taskState.interactive = true;
    await ctx.answer("Всё отмечено ✅");
    await sendTasks(ctx.chatId);
    return;
  }
  if (data.startsWith("btn:")) {
    const name = data.slice(4);
    await ctx.answer("Ты нажал: " + name + " (" + (ctx.from.username || "друг") + ")");
    if (name === "danger") {
      await ctx.reply("⚠️ Кнопка Danger тоже работает — просто показывает предупреждение.");
    }
    return;
  }
  if (data === "photo:like") {
    await ctx.answer("Рад, что понравилось! 📸");
    return;
  }
  await ctx.answer("Кнопка нажата: " + data + " (" + (ctx.from.username || "друг") + ")");
});

bot.on("inline_query", async (ctx) => {
  const q = ctx.query.trim() || "привет";
  if (!ctx.offset) {
    const results: import("../src/index.js").InlineQueryResult[] = [
      {
        type: "article",
        id: "echo-1",
        title: "Эхо: " + q,
        description: "Article · HTML-разметка",
        input_message_content: { message_text: "<b>Инлайн:</b> " + q + " · <i>Gomo6</i>", parse_mode: "HTML" },
        reply_markup: {
          inline_keyboard: [[
            { text: "Нажми меня", callback_data: "inline-ping" },
            { text: "🎨 Rich-пост", callback_data: "demo:rich" },
          ]],
        },
      },
      {
        type: "rich",
        id: "echo-rich",
        title: "Rich-результат: " + q,
        description: "Inline 2.0 · rich_message",
        thumb_url: "https://picsum.photos/seed/gomo6-inline-rich/200/200",
        input_message_content: {
          rich_message: {
            blocks: [
              { type: "heading", level: 3, text: "✨ Rich из inline-режима" },
              { type: "paragraph", text: `Выбрано в инлайне: [b]${q.replace(/[[\]]/g, "")}[/b]` },
              { type: "list", items: [{ text: "article", checked: true }, { text: "rich", checked: true }] },
              { type: "buttons", buttons: [{ text: "Ответить", callback_data: "inline:rich", style: "primary" }] },
            ],
          },
        },
      },
      {
        type: "photo",
        id: "echo-photo",
        title: "Фото: " + q,
        description: "Inline-результат photo_url",
        photo_url: "https://picsum.photos/seed/gomo6-inline/700/450",
        thumb_url: "https://picsum.photos/seed/gomo6-inline/200/120",
        caption: "📷 Инлайн-фото: <b>" + q + "</b>",
        parse_mode: "HTML",
      },
      {
        type: "document",
        id: "echo-doc",
        title: "PDF-документ",
        description: "Inline-результат document_url",
        thumb_url: "https://picsum.photos/seed/gomo6-inline-doc/200/200",
        document_url: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
        caption: "📄 Документ из inline-режима",
      },
      {
        type: "video",
        id: "echo-video",
        title: "Видео-демо",
        description: "Inline-результат video_url",
        video_url: "https://www.w3schools.com/html/mov_bbb.mp4",
        caption: "🎬 Видео из inline-режима",
      },
      ...(stickerId
        ? [{ type: "sticker" as const, id: "echo-sticker", title: "Стикер из каталога", sticker: stickerId }]
        : []),
    ];
    await ctx.answer(results, {
      next_offset: "page2",
      cache_time: q === "кэш" ? 300 : 0,
      switch_pm_text: "Открыть Demo Echo Bot",
      switch_pm_parameter: "inline",
    });
    return;
  }
  await ctx.answer([
    {
      type: "article",
      id: "echo-2",
      title: "Цитата: «" + q + "»",
      description: "Страница 2 · курсив",
      input_message_content: { message_text: "<i>" + q + "</i> — <b>Demo Echo Bot</b>", parse_mode: "HTML" },
    },
  ], { cache_time: 0 });
});

bot.on("chosen_inline_result", (ctx) => {
  console.log("[demo-bot] chosen", ctx.resultId, ctx.query, ctx.messageId);
});
bot.on("message_generation_stopped", async (ctx) => {
  const key = `${ctx.chatId}:${ctx.draftId}`;
  activeStreams.set(key, false);
  console.log("[demo-bot] generation stopped", ctx.draftId);
  try {
    await bot.sendMessage({
      chat_id: ctx.chatId,
      parse_mode: "HTML",
      text: `<b>⏹ Генерация остановлена</b>\n\nПришёл апдейт <code>message_generation_stopped</code> (draft_id: <code>${ctx.draftId}</code>).`,
    });
  } catch (err) {
    console.log("[demo-bot] stop ack failed:", (err as Error).message);
  }
});
bot.on("edited_message", async (ctx) => {
  try {
    await ctx.edit("Исправлено: " + ctx.text);
  } catch (err) {
    console.log("[demo-bot] edit skipped:", (err as Error).message);
  }
});
bot.on("message_deleted", (ctx) => {
  console.log("[demo-bot] deleted", ctx.messageId);
});
bot.on("message_reaction", (ctx) => {
  const added = (ctx.reaction.new_reaction || []).map((r) => r.emoji || r.type).join(" ");
  if (added) console.log("[demo-bot] reaction", added);
});
bot.on("my_chat_member", async (ctx) => {
  if (ctx.myChatMember.new_chat_member?.status === "member") {
    try {
      await sendWelcome(ctx.myChatMember.chat.id);
    } catch (err) {
      console.log("[demo-bot] welcome failed:", (err as Error).message);
    }
  }
});

// Demo Web App invoice: confirm payment with a chat message.
bot.on("drops_payment", async (ctx) => {
  const payment = ctx.payment;
  const payload = payment.payload && typeof payment.payload === "object"
    ? payment.payload as Record<string, unknown>
    : null;
  if (payload?.source !== "webapp-demo") return;
  if (payment.status === "paid") {
    await ctx.bot.sendMessage({
      chat_id: payment.chat_id,
      text: `✅ Оплата получена: ${payment.amount} дропсов («${payment.description}»). Платёж прошёл внутри Web App.`,
    });
  } else if (payment.status === "declined" || payment.status === "expired" || payment.status === "cancelled") {
    await ctx.bot.sendMessage({
      chat_id: payment.chat_id,
      text: `Счёт из Web App: статус ${payment.status} (${payment.amount} дропсов).`,
    });
  }
});

// Drops payment updates (paid/declined/expired/cancelled) drive blackjack.
bot.on("update", async (update) => {
  try {
    await blackjack.handleUpdate(update);
  } catch (err) {
    console.error("[blackjack] update error:", (err as Error).message);
  }
});

void bot.setMyCommands({
  commands: [
    { command: "start", description: "Приветствие и клавиатура бота" },
    { command: "help", description: "Список всех команд" },
    { command: "rich", description: "Rich-пост из Markdown" },
    { command: "richv2", description: "Редактируемый rich-пост (v2)" },
    { command: "math", description: "Math-рендер формул" },
    { command: "richmedia", description: "Фото и документ внутри rich" },
    { command: "draft", description: "Стриминг текстового черновика" },
    { command: "stream", description: "Стриминг rich-черновика со «Стоп»" },
    { command: "keyboard", description: "Inline-кнопки v2 (copy/style/disabled/deep-link)" },
    { command: "force", description: "force_reply + плейсхолдер" },
    { command: "request", description: "request_user + one_time_keyboard" },
    { command: "webapp", description: "Web App (Mini App): кнопка и меню" },
    { command: "tasks", description: "Чек-лист с кнопкой" },
    { command: "table", description: "Таблица и цитата" },
    { command: "gallery", description: "Галерея изображений" },
    { command: "html", description: "Rich-пост из HTML" },
    { command: "buttons", description: "Все стили кнопок в теле" },
    { command: "album", description: "Альбом из трёх фото" },
    { command: "blackjack", description: "Игра в 21 на дропсы" },
    { command: "photo", description: "Фото с HTML-подписью" },
    { command: "sticker", description: "Стикер из каталога" },
    { command: "emoji", description: "Кастомный эмодзи" },
    { command: "entities", description: "Форматирование через entities" },
    { command: "time", description: "Время сервера" },
    { command: "hide", description: "Убрать клавиатуру" },
  ],
}).catch((err) => console.error("[demo-bot] setMyCommands failed:", (err as Error).message));

console.log("[demo-bot] polling started");
void loadCatalog().then(() => {
  console.log("[demo-bot] catalog:", { stickerId, emojiId });
});
void bot.startPolling({ timeout: 25 });
