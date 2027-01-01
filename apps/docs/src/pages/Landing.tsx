import { Link } from "react-router-dom";

const cards = [
  {
    kicker: "Bot API v2.0",
    title: "Боты",
    description:
      "Создание бота через @witchhutbot или API, токен, long polling и webhooks, сообщения, стикеры, кастомные эмодзи, альбомы, rich-сообщения, drafts/стриминг, клавиатуры v2, Web Apps, inline-режим и SDK @gomo6/bot.",
    to: "/bots",
    link: "Bot API и SDK",
  },
  {
    kicker: "OAuth 2.0 + OpenID Connect",
    title: "Авторизация",
    description:
      "Вход через gomo6 для сторонних приложений: Authorization Code + PKCE, токены и refresh, UserInfo, TypeScript-клиент без зависимостей и полный справочник endpoint'ов.",
    to: "/oauth",
    link: "OAuth 2.0",
  },
  {
    kicker: "REST",
    title: "API Reference",
    description:
      "Интерактивная справка по REST API платформы: запросы, схемы ответов и параметры, сгенерированные из OpenAPI-спецификации.",
    to: "/rest-api",
    link: "Открыть API Reference",
  },
];

export function Landing() {
  return (
    <div className="doc-page">
      <header className="page-head">
        <div className="eyebrow">Developer documentation</div>
        <h1 className="page-title">Документация gomo6</h1>
        <p className="page-description">
          Всё для интеграции с gomo6: Bot API и SDK для ботов, OAuth 2.0 для входа через
          платформу и REST API для работы с данными.
        </p>
        <div className="page-actions">
          <Link to="/bots" className="doc-button doc-button-primary">
            Начать с ботов
          </Link>
          <a
            href="https://gomo6.wtf"
            target="_blank"
            rel="noopener noreferrer"
            className="doc-button doc-button-quiet"
          >
            gomo6.wtf ↗
          </a>
        </div>
      </header>

      <div className="doc-grid cols-3">
        {cards.map((card) => (
          <Link key={card.to} to={card.to} className="doc-card is-interactive doc-home-card">
            <div className="doc-card-kicker">{card.kicker}</div>
            <h2>{card.title}</h2>
            <p>{card.description}</p>
            <span className="doc-card-link">{card.link} →</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
