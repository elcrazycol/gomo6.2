import { DocPage, PageHeader, Section, Badge } from '../components/Doc'

const endpoints = [
  { method: 'GET', path: '/oauth/authorize', desc: 'Авторизация пользователя (редирект)', auth: '—' },
  { method: 'POST', path: '/oauth/token', desc: 'Обмен кода на токены', auth: 'client_secret' },
  { method: 'POST', path: '/oauth/revoke', desc: 'Отзыв токена', auth: 'client_secret' },
  { method: 'GET', path: '/oauth/userinfo', desc: 'Информация о пользователе', auth: 'Bearer' },
  { method: 'POST', path: '/oauth/introspect', desc: 'Интроспекция токена', auth: 'Bearer / client' },
  { method: 'GET', path: '/oauth/app-info', desc: 'Информация о приложении', auth: '—' },
  { method: 'GET', path: '/.well-known/openid-configuration', desc: 'OpenID Discovery', auth: '—' },
  { method: 'GET', path: '/.well-known/jwks.json', desc: 'Публичные ключи JWT', auth: '—' },
]

const scopes = [
  { scope: 'openid', claims: 'sub', desc: 'Базовая аутентификация', tone: 'accent' },
  { scope: 'profile', claims: 'name, preferred_username, picture', desc: 'Данные профиля', tone: 'info' },
  { scope: 'email', claims: 'email, email_verified', desc: 'Email адрес', tone: 'amber' },
  { scope: 'offline_access', claims: '—', desc: 'Refresh token', tone: 'purple' },
]

const auditActions = [
  ['authorize', 'Пользователь разрешил доступ'],
  ['token_exchange', 'Обмен кода на токены'],
  ['token_refresh', 'Обновление токена'],
  ['token_revoke', 'Отзыв токена'],
  ['token_introspect', 'Интроспекция токена'],
  ['app_created', 'Создание приложения'],
  ['app_updated', 'Обновление приложения'],
  ['app_deleted', 'Удаление приложения'],
  ['secret_regenerated', 'Сброс client_secret'],
  ['user_tokens_revoked', 'Отзыв токенов пользователя'],
]

const clientComparison = [
  ['client_secret', 'Требуется', 'Не требуется'],
  ['PKCE', 'Опционально', 'Обязательно'],
  ['Refresh token', 'Да', 'Да'],
  ['Интроспекция', 'По client_secret', 'По Bearer токену'],
  ['Пример', 'Node.js, Go, Python', 'React, Vue, Swift'],
]

const methodColor: Record<string, string> = {
  GET: 'var(--accent-color)',
  POST: 'var(--blue)',
  PUT: 'var(--amber)',
  DELETE: 'var(--red)',
}

const scopeColor: Record<string, string> = {
  accent: 'var(--accent-color)',
  info: 'var(--blue)',
  amber: 'var(--amber)',
  purple: 'var(--purple)',
}

export const OAuthReference = () => {
  return (
    <DocPage>
      <PageHeader
        eyebrow="OAuth 2.0 · OpenID Connect"
        title="Справочник"
        description="Все endpoint'ы, scopes, типы клиентов и audit log OAuth-системы gomo6."
        meta={
          <>
            <Badge tone="accent">Endpoints</Badge>
            <Badge>Scopes</Badge>
            <Badge>Audit log</Badge>
          </>
        }
      />

      <Section title="Endpoint'ы" lead="Все OAuth 2.0 / OpenID Connect endpoint'ы сервера gomo6:">
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead>
              <tr>
                <th>Method</th>
                <th>Path</th>
                <th>Описание</th>
                <th>Auth</th>
              </tr>
            </thead>
            <tbody>
              {endpoints.map((ep) => (
                <tr key={ep.path}>
                  <td>
                    <code style={{ color: methodColor[ep.method] || 'var(--text-soft)', background: 'transparent', border: 0, padding: 0, fontWeight: 700 }}>
                      {ep.method}
                    </code>
                  </td>
                  <td><code>{ep.path}</code></td>
                  <td>{ep.desc}</td>
                  <td><span className="doc-empty" style={{ fontFamily: 'var(--mono)', fontSize: '0.72rem' }}>{ep.auth}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Scopes" lead="Какие данные запрашивать и что вы получите:">
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead>
              <tr>
                <th>Scope</th>
                <th>Claims</th>
                <th>Описание</th>
              </tr>
            </thead>
            <tbody>
              {scopes.map((item) => (
                <tr key={item.scope}>
                  <td>
                    <code style={{ color: scopeColor[item.tone], background: 'transparent', border: 0, padding: 0 }}>
                      {item.scope}
                    </code>
                  </td>
                  <td>{item.claims}</td>
                  <td>{item.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="Audit Log"
        lead="Все действия в OAuth-системе логируются для безопасности. Лог содержит user_id, client_id, название приложения, IP-адрес и timestamp."
      >
        <div className="doc-grid cols-2">
          {auditActions.map(([action, desc]) => (
            <div key={action} className="doc-card" style={{ padding: '11px 14px', display: 'flex', alignItems: 'baseline', gap: 12 }}>
              <code style={{ fontFamily: 'var(--mono)', fontSize: '0.74rem', color: 'var(--text-soft)', flexShrink: 0 }}>{action}</code>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{desc}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Сравнение типов клиентов">
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead>
              <tr>
                <th>Характеристика</th>
                <th>Confidential</th>
                <th>Public</th>
              </tr>
            </thead>
            <tbody>
              {clientComparison.map(([feature, conf, pub]) => (
                <tr key={feature}>
                  <td style={{ color: 'var(--text-soft)' }}>{feature}</td>
                  <td style={{ color: 'var(--purple)' }}>{conf}</td>
                  <td style={{ color: 'var(--accent-color)' }}>{pub}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </DocPage>
  )
}
