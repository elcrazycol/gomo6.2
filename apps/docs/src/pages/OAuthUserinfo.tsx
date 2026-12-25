import { DocPage, PageHeader, Section, Callout, Panel, Badge } from '../components/Doc'
import { CodeBlock } from '../components/CodeBlock'

const curlUserinfo = `curl http://localhost:8080/oauth/userinfo \\
  -H "Authorization: Bearer ACCESS_TOKEN"`

const userinfoResponse = `{
  "sub": "user_uuid",
  "name": "Имя пользователя",
  "preferred_username": "username",
  "email": "user@example.com",
  "email_verified": true,
  "picture": "https://cdn.gomo6.net/avatars/..."
}`

const curlTokenExtract = `// Расшифровка ID токена (клиентская сторона)
function parseUserFromIdToken(idToken) {
  const payload = idToken.split('.')[1];
  const decoded = JSON.parse(atob(payload));
  return {
    sub: decoded.sub,
    name: decoded.name,
    email: decoded.email,
    picture: decoded.picture,
  };
}`

const claims = [
  { claim: 'sub', type: 'string', scope: 'openid', scopeTone: 'accent', desc: 'Уникальный ID пользователя' },
  { claim: 'name', type: 'string', scope: 'profile', scopeTone: 'info', desc: 'Отображаемое имя' },
  { claim: 'preferred_username', type: 'string', scope: 'profile', scopeTone: 'info', desc: 'Имя пользователя (логин)' },
  { claim: 'picture', type: 'string (URL)', scope: 'profile', scopeTone: 'info', desc: 'URL аватара пользователя' },
  { claim: 'email', type: 'string', scope: 'email', scopeTone: 'amber', desc: 'Email адрес' },
  { claim: 'email_verified', type: 'boolean', scope: 'email', scopeTone: 'amber', desc: 'Подтверждён ли email' },
]

const exampleUsage = `async function displayUserProfile() {
  // UserInfo запрос
  const res = await fetch('http://localhost:8080/oauth/userinfo', {
    headers: { Authorization: 'Bearer ' + accessToken }
  });
  const user = await res.json();

  return (
    <div>
      <img src={user.picture} alt={user.name} />
      <h2>{user.name}</h2>
      <p>@{user.preferred_username}</p>
      <p>{user.email}</p>
    </div>
  );
}`

export const OAuthUserinfo = () => {
  return (
    <DocPage>
      <PageHeader
        eyebrow="OpenID Connect"
        title="Данные пользователя"
        description="Получение информации о пользователе через UserInfo endpoint и ID Token."
        meta={
          <>
            <Badge tone="accent">UserInfo</Badge>
            <Badge>ID Token</Badge>
            <Badge>Claims</Badge>
          </>
        }
      />

      <div className="doc-grid cols-2">
        <Panel>
          <div className="doc-card-kicker">UserInfo Endpoint</div>
          <h3 className="doc-card-title">GET-запрос с Bearer token</h3>
          <p className="doc-card-text">
            Возвращает полную информацию о пользователе. Требуется валидный access_token.
          </p>
        </Panel>
        <Panel>
          <div className="doc-card-kicker">ID Token · OpenID Connect</div>
          <h3 className="doc-card-title">JWT с claims пользователя</h3>
          <p className="doc-card-text">
            Полученный при обмене кода. Можно расшифровать на клиенте без дополнительных запросов.
          </p>
        </Panel>
      </div>

      <Section title="UserInfo Endpoint" lead="Используйте access_token для получения информации о пользователе:">
        <CodeBlock language="bash" code={curlUserinfo} />
        <Panel>
          <div className="doc-subtitle">Формат ответа</div>
          <pre className="doc-code" style={{ margin: 0, padding: '14px 16px', overflowX: 'auto' }}>
            <code style={{ fontFamily: 'var(--mono)', fontSize: '0.78rem', lineHeight: 1.7, color: '#d5dce3' }}>{userinfoResponse}</code>
          </pre>
        </Panel>
      </Section>

      <Section title="Доступные claims" lead="Какие данные вы получите в зависимости от запрошенных scopes:">
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead>
              <tr>
                <th>Claim</th>
                <th>Тип</th>
                <th>Scope</th>
                <th>Описание</th>
              </tr>
            </thead>
            <tbody>
              {claims.map((row) => (
                <tr key={row.claim}>
                  <td><code>{row.claim}</code></td>
                  <td>{row.type}</td>
                  <td style={{ color: row.scopeTone === 'accent' ? 'var(--accent-color)' : row.scopeTone === 'amber' ? 'var(--amber)' : 'var(--blue)' }}>
                    <code style={{ color: 'inherit', background: 'transparent', border: 0, padding: 0 }}>{row.scope}</code>
                  </td>
                  <td>{row.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="ID Token (OpenID Connect)">
        <Callout tone="success" title="Данные без лишних запросов">
          <p>
            ID Token — это JWT, который вы получаете вместе с access_token. Он уже содержит базовую
            информацию о пользователе. Расшифруйте его на клиенте — никаких дополнительных HTTP-запросов не нужно.
          </p>
        </Callout>
        <CodeBlock language="javascript" code={curlTokenExtract} />
        <div className="doc-grid cols-2">
          <Panel>
            <div className="doc-subtitle">UserInfo</div>
            <ul className="doc-list is-accent">
              <li>Всегда актуальные данные</li>
              <li>Дополнительные claims из profile/email</li>
              <li>Требует HTTP-запрос</li>
            </ul>
          </Panel>
          <Panel>
            <div className="doc-subtitle">ID Token</div>
            <ul className="doc-list">
              <li>Мгновенно, без запросов</li>
              <li>Работает офлайн</li>
              <li>Данные на момент выдачи</li>
            </ul>
          </Panel>
        </div>
      </Section>

      <Section title="Пример использования" lead="После авторизации отобразите данные пользователя:">
        <CodeBlock language="tsx" code={exampleUsage} />
      </Section>
    </DocPage>
  )
}
