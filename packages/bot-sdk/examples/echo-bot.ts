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
const bot = new Bot({
  token: process.env.GOMO6_BOT_TOKEN ?? "",
  baseUrl,
});

bot.on("error", (err) => console.error("[demo-bot]", (err as Error).message));

const blackjack = setupBlackjack(bot);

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
      [{ text: "🎨 Rich-пост" }, { text: "✅ Задачи" }],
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
    "",
    "> Нажми кнопку **клавиатуры бота** слева от эмодзи в строке ввода — она откроет кнопки вместо системной клавиатуры.",
    "",
    "Можно просто написать текст — верну эхом. Отправь стикер — пришлю его обратно. Ещё есть команды /help, /rich, /tasks, /table, /gallery, /html, /buttons, /album, /blackjack, /photo, /sticker, /emoji, /entities, /time, /hide.",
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
    '<tg-button-row align="center">',
    '  <tg-button type="callback_data" style="success" data="demo:like">👍 Нравится</tg-button>',
    '  <tg-button type="copy_text" style="link" text="GOMO6-RICH">📋 Скопировать код</tg-button>',
    '  <tg-button type="url" style="primary" url="https://gomo6.wtf">🌐 Сайт</tg-button>',
    "</tg-button-row>",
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
            ["[b]Markdown[/b]", "Быстрые посты и новости", "через `<tg-button-row>`"],
            ["[i]HTML[/i]", "Точная разметка и блоки", "через `<tg-button-row>`"],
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
    '<p>Текст <b>жирный</b>, <i>курсив</i>, <u>подчёркнутый</u>, <s>зачёркнутый</s>, <mark>маркер</mark>, <code>код</code>, <sub>sub</sub><sup>sup</sup>, <tg-spoiler>спойлер</tg-spoiler>, <a href="https://gomo6.wtf">ссылка</a>.</p>',
    '<ul><li>список</li><li><input type="checkbox" checked>готово</li><li><input type="checkbox">в работе</li></ul>',
    '<blockquote>HTML-цитата с автором<cite>Demo Echo Bot</cite></blockquote>',
    '<pre><code class="language-python">print("Hello, Gomo6!")</code></pre>',
    '<hr/>',
    '<figure><img src="https://picsum.photos/seed/gomo6-html/900/450"/><figcaption>Figure с подписью<cite>picsum</cite></figcaption></figure>',
    '<table><tr><th>Тег</th><th>Результат</th></tr><tr><td>&lt;b&gt;</td><td><b>жирный</b></td></tr><tr><td>&lt;mark&gt;</td><td><mark>маркер</mark></td></tr></table>',
    '<tg-button-row align="center">',
    '  <tg-button type="callback_data" style="success" data="demo:html">🧩 HTML работает</tg-button>',
    '  <tg-button type="url" style="link" url="https://gomo6.wtf">🌐 Gomo6</tg-button>',
    '</tg-button-row>',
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
    caption: "<b>Фото</b> с HTML-подписью, <i>курсивом</i> и <tg-spoiler>спойлером</tg-spoiler>.",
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
    '<tg-button-row align="center"><tg-button type="callback_data" style="primary" data="demo:time">🔄 Обновить</tg-button><tg-button type="callback_data" style="success" data="demo:rich">🎨 Rich-пост</tg-button></tg-button-row>',
  ].join("\n");
  await bot.sendRichMessage({
    chat_id: chatId,
    rich_message: { markdown },
    reply_to_message_id: replyTo,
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
    await ctx.answer([
      {
        type: "article",
        id: "echo-1",
        title: "Эхо: " + q,
        description: "Страница 1 · HTML-разметка",
        input_message_content: { message_text: "<b>Инлайн:</b> " + q + " · <i>Gomo6</i>", parse_mode: "HTML" },
        reply_markup: {
          inline_keyboard: [[
            { text: "Нажми меня", callback_data: "inline-ping" },
            { text: "🎨 Rich-пост", callback_data: "demo:rich" },
          ]],
        },
      },
    ], { next_offset: "page2", cache_time: q === "кэш" ? 300 : 0 });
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

// Drops payment updates (paid/declined/expired/cancelled) drive blackjack.
bot.on("update", async (update) => {
  try {
    await blackjack.handleUpdate(update);
  } catch (err) {
    console.error("[blackjack] update error:", (err as Error).message);
  }
});

console.log("[demo-bot] polling started");
void loadCatalog().then(() => {
  console.log("[demo-bot] catalog:", { stickerId, emojiId });
});
void bot.startPolling({ timeout: 25 });
