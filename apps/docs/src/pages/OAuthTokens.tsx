import { DocPage, PageHeader, Section, Callout, Panel, InlineCode, Badge } from '../components/Doc'
import { CodeBlock } from '../components/CodeBlock'

const curlRefresh = `curl -X POST http://localhost:8080/oauth/token \\
  -H "Content-Type: application/x-www-form-urlencoded" \\
  -d "grant_type=refresh_token" \\
  -d "refresh_token=YOUR_REFRESH_TOKEN" \\
  -d "client_id=app_abc123" \\
  -d "client_secret=secret_xyz"`

const curlRevoke = `curl -X POST http://localhost:8080/oauth/revoke \\
  -H "Content-Type: application/x-www-form-urlencoded" \\
  -d "token=ACCESS_OR_REFRESH_TOKEN" \\
  -d "token_hint=access_token" \\
  -d "client_id=app_abc123" \\
  -d "client_secret=secret_xyz"`

const curlIntrospect = `curl -X POST http://localhost:8080/oauth/introspect \\
  -H "Content-Type: application/x-www-form-urlencoded" \\
  -H "Authorization: Bearer RESOURCE_SERVER_TOKEN" \\
  -d "token=ACCESS_TOKEN"`

const introspectResponse = `{
  "active": true,
  "scope": "openid profile email",
  "client_id": "app_abc123",
  "sub": "user_uuid",
  "token_type": "Bearer",
  "exp": 1712345678,
  "iat": 1712342078
}`

const lifecycle = [
  { step: '01', title: 'Получение', desc: 'Authorization code → токены (срок: 1 час)' },
  { step: '02', title: 'Использование', desc: 'API запросы с Bearer токеном' },
  { step: '03', title: 'Обновление / Отзыв', desc: 'Refresh при истечении или Revoke при выходе' },
]

export const OAuthTokens = () => {
  return (
    <DocPage>
      <PageHeader
        eyebrow="OAuth 2.0"
        title="Управление токенами"
        description="Обновление, отзыв и интроспекция OAuth-токенов."
        meta={
          <>
            <Badge tone="accent">Refresh Token</Badge>
            <Badge>Revoke</Badge>
            <Badge>RFC 7662</Badge>
          </>
        }
      />

      <Section title="Жизненный цикл токена">
        <ol className="doc-steps-grid cols-3">
          {lifecycle.map((item) => (
            <li key={item.step} className="doc-step-card">
              <div className="doc-step-num">{item.step}</div>
              <div className="doc-step-title" style={{ marginTop: 8 }}>{item.title}</div>
              <p className="doc-step-text">{item.desc}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="Обновление токена">
        <Callout tone="success" title="Когда access_token истекает">
          <p>
            Access token живёт 1 час. Для получения нового используйте refresh token. Требуется scope{' '}
            <InlineCode>offline_access</InlineCode> при авторизации.
          </p>
        </Callout>
        <CodeBlock language="bash" code={curlRefresh} />
        <Panel>
          <div className="doc-subtitle">Параметры</div>
          <ul className="doc-list">
            <li><InlineCode>grant_type</InlineCode> — <InlineCode>refresh_token</InlineCode></li>
            <li><InlineCode>refresh_token</InlineCode> — ваш refresh token</li>
            <li><InlineCode>client_id</InlineCode> / <InlineCode>client_secret</InlineCode> — для confidential клиентов</li>
          </ul>
        </Panel>
      </Section>

      <Section title="Отзыв токена">
        <p className="doc-section-lead">
          При выходе пользователя из вашего приложения рекомендуется отозвать токен. Это деактивирует
          как access, так и refresh токены.
        </p>
        <CodeBlock language="bash" code={curlRevoke} />
        <Callout tone="warn" title="Важно">
          <p>
            После отзыва токена все API-запросы с ним будут отклонены с HTTP 401. Сохраните
            идемпотентность на клиенте.
          </p>
        </Callout>
      </Section>

      <Section
        title="Интроспекция токена (RFC 7662)"
        lead="Проверьте валидность токена. Используется resource server'ами для верификации без расшифровки JWT."
      >
        <CodeBlock language="bash" code={curlIntrospect} />
        <Panel>
          <div className="doc-subtitle">Формат ответа</div>
          <pre className="doc-code" style={{ margin: 0, padding: '14px 16px', overflowX: 'auto' }}>
            <code style={{ fontFamily: 'var(--mono)', fontSize: '0.78rem', lineHeight: 1.7, color: '#d5dce3' }}>{introspectResponse}</code>
          </pre>
        </Panel>
        <div className="doc-grid cols-2">
          <Panel>
            <div className="doc-subtitle">Аутентификация</div>
            <ul className="doc-list">
              <li>Через <InlineCode>client_id + client_secret</InlineCode></li>
              <li>Через <InlineCode>Authorization: Bearer</InlineCode></li>
            </ul>
          </Panel>
          <Panel>
            <div className="doc-subtitle">Ключевые поля ответа</div>
            <ul className="doc-list is-accent">
              <li><InlineCode>active</InlineCode> — true/false</li>
              <li><InlineCode>scope</InlineCode> — разрешённые scopes</li>
              <li><InlineCode>sub</InlineCode> — ID пользователя</li>
              <li><InlineCode>exp</InlineCode> — expires timestamp</li>
            </ul>
          </Panel>
        </div>
      </Section>
    </DocPage>
  )
}
