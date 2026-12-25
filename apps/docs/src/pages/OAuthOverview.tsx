import { Link } from 'react-router-dom'
import { DocPage, PageHeader, Section, Callout, Badge, Panel } from '../components/Doc'

const rootDomain = typeof window !== 'undefined' ? window.location.hostname.replace(/^(docs|dev|www)\./, '') : 'localhost'

const docLinks = [
  {
    to: '/oauth/authorization',
    title: 'Авторизация',
    desc: 'Redirect flow, consent screen, PKCE и обмен кода на токены',
  },
  {
    to: '/oauth/tokens',
    title: 'Управление токенами',
    desc: 'Refresh, отзыв и интроспекция токенов (RFC 7662)',
  },
  {
    to: '/oauth/userinfo',
    title: 'Данные пользователя',
    desc: 'UserInfo endpoint, ID Token и доступные claims',
  },
  {
    to: '/oauth/client-library',
    title: 'TypeScript-клиент',
    desc: 'OAuthClient и React hook useOAuth без внешних зависимостей',
  },
  {
    to: '/oauth/reference',
    title: 'Справочник',
    desc: 'Endpoint\'ы, scopes, audit log и сравнение типов клиентов',
  },
]

export const OAuthOverview = () => {
  return (
    <DocPage>
      <PageHeader
        eyebrow="OAuth 2.0 · OpenID Connect"
        title="OAuth 2.0 API"
        description="Стандартный вход «Войти через gomo6» для сторонних сайтов и приложений. Поддерживаются confidential и public клиенты, PKCE (S256), refresh tokens и интроспекция по RFC 7662."
        meta={
          <>
            <Badge tone="accent">OpenID Connect</Badge>
            <Badge>Authorization Code</Badge>
            <Badge>PKCE S256</Badge>
            <Badge>RFC 7662</Badge>
          </>
        }
        actions={
          <a
            href={window.location.protocol + '//' + window.location.host + '/.well-known/openid-configuration'}
            target="_blank"
            rel="noopener noreferrer"
            className="doc-button"
          >
            Discovery document ↗
          </a>
        }
      />

      <Section title="Быстрая интеграция">
        <p className="doc-section-lead">
          gomo6 предоставляет стандартный OAuth 2.0 + OpenID Connect API для авторизации
          пользователей. Вы можете реализовать flow самостоятельно через HTTP или использовать
          TypeScript-клиент из документации.
        </p>
        <div className="doc-grid cols-3">
          <Panel>
            <div className="doc-card-kicker">Безопасность</div>
            <h3 className="doc-card-title">PKCE, state, nonce</h3>
            <p className="doc-card-text">CSRF-защита и code challenge S256 для публичных клиентов.</p>
          </Panel>
          <Panel>
            <div className="doc-card-kicker">Клиенты</div>
            <h3 className="doc-card-title">Confidential и Public</h3>
            <p className="doc-card-text">Серверные приложения с secret или SPA и мобильные без него.</p>
          </Panel>
          <Panel>
            <div className="doc-card-kicker">Совместимость</div>
            <h3 className="doc-card-title">SPA, mobile, server</h3>
            <p className="doc-card-text">Node.js, Go, Python, PHP, Java, React, Vue, Swift, Kotlin.</p>
          </Panel>
        </div>
      </Section>

      <Section title="Начало работы в 3 шага">
        <ol className="doc-steps">
          <li className="doc-step">
            <span className="doc-step-num">01</span>
            <div>
              <h3 className="doc-step-title">Создайте приложение</h3>
              <p className="doc-step-text">
                Зайдите в{' '}
                <a
                  href={'//dev.' + rootDomain}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="doc-card-link"
                  style={{ marginTop: 0 }}
                >
                  Dev Dashboard
                </a>{' '}
                → «OAuth приложения» → «Создать приложение». Укажите название и redirect URI.
              </p>
            </div>
          </li>
          <li className="doc-step">
            <span className="doc-step-num">02</span>
            <div>
              <h3 className="doc-step-title">Добавьте кнопку входа</h3>
              <p className="doc-step-text">
                Используйте готовый TypeScript-клиент или соберите URL авторизации вручную.
                Для public клиентов обязателен PKCE (S256).
              </p>
            </div>
          </li>
          <li className="doc-step">
            <span className="doc-step-num">03</span>
            <div>
              <h3 className="doc-step-title">Получайте данные пользователя</h3>
              <p className="doc-step-text">
                Обменяйте code на access_token и запрашивайте профиль через UserInfo endpoint
                или читайте claims из ID Token.
              </p>
            </div>
          </li>
        </ol>
      </Section>

      <Section title="Типы клиентов">
        <div className="doc-grid cols-2">
          <Panel>
            <div className="doc-card-kicker">Серверные приложения</div>
            <h3 className="doc-card-title">Confidential</h3>
            <ul className="doc-list" style={{ marginTop: 12 }}>
              <li>Хранит client_secret на сервере</li>
              <li>Поддерживает refresh и introspect</li>
              <li>Node.js, Go, Python, PHP, Java</li>
            </ul>
          </Panel>
          <Panel>
            <div className="doc-card-kicker">SPA и мобильные</div>
            <h3 className="doc-card-title">Public</h3>
            <ul className="doc-list is-accent" style={{ marginTop: 12 }}>
              <li>Использует PKCE (S256)</li>
              <li>Не требует client_secret</li>
              <li>React, Vue, Swift, Kotlin</li>
            </ul>
          </Panel>
        </div>
        <Callout title="Redirect URI">
          <p>
            URI из запроса авторизации должен точно совпадать с одним из разрешённых URI
            приложения в Dev Dashboard. Для localhost разрешён http, для остальных — https.
          </p>
        </Callout>
      </Section>

      <Section title="Документация">
        <div className="doc-grid cols-2">
          {docLinks.map((item) => (
            <Link key={item.to} to={item.to} className="doc-link-card">
              <div>
                <div className="doc-link-card-title">{item.title}</div>
                <div className="doc-link-card-desc">{item.desc}</div>
              </div>
              <span className="doc-link-card-arrow" aria-hidden="true">→</span>
            </Link>
          ))}
        </div>
      </Section>
    </DocPage>
  )
}
