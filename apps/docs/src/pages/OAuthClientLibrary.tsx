import { useState } from 'react'
import { DocPage, PageHeader, Section, Panel, InlineCode, Badge } from '../components/Doc'
import { CodeBlock } from '../components/CodeBlock'

const codeConstructor = `import { OAuthClient } from './oauth';

const client = new OAuthClient({
  clientId: 'app_abc123',
  redirectUri: 'https://myapp.com/callback',
  authorizationBaseUrl: 'https://gomo6.net',
});`

const codeExchange = `const tokens = await client.exchangeCode({
  code: 'auth_code_from_callback',
  codeVerifier: 'saved_verifier',
});

console.log(tokens.accessToken);   // JWT токен
console.log(tokens.refreshToken);  // для обновления
console.log(tokens.idToken);       // OpenID Connect
console.log(tokens.expiresIn);     // 3600`

const codeUserinfo = `const user = await client.getUserinfo(accessToken);
console.log(user.sub);                // 'user_uuid'
console.log(user.name);              // 'Имя пользователя'
console.log(user.preferredUsername); // 'username'
console.log(user.email);             // 'user@example.com'
console.log(user.picture);           // 'https://...'`

const codeGetToken = `// Автоматически вернёт токен, обновив его при необходимости
const token = await client.getAccessToken();
if (!token) {
  // Пользователь не авторизован — редирект на логин
  return;
}

// Используйте токен для API запросов
const res = await fetch('/api/data', {
  headers: { Authorization: 'Bearer ' + token },
});`

const codeStartAuth = `const { url, verifier } = await client.startAuthorization({
  scope: 'openid profile email',
});

// Сохраните verifier для callback
sessionStorage.setItem('pkce_verifier', verifier);

// Редирект на страницу авторизации
window.location.href = url.toString();`

const codeCallback = `// На странице /callback
const tokens = await client.handleCallback(
  window.location.href,
  sessionStorage.getItem('pkce_verifier'),
  sessionStorage.getItem('oauth_state'),
);`

const codeError = `import { OAuthError } from './oauth';

try {
  const tokens = await client.exchangeCode({ code, codeVerifier });
} catch (err) {
  if (err instanceof OAuthError) {
    console.error(err.error);              // 'invalid_grant'
    console.error(err.errorDescription);   // 'Authorization code expired'
    console.error(err.httpStatus);         // 400
  }
}`

const quickStartCode = `import { OAuthClient } from './oauth';

const oauth = new OAuthClient({
  clientId: 'app_abc123',
  redirectUri: 'https://myapp.com/callback',
  authorizationBaseUrl: 'https://gomo6.net',
});

// 1. Авторизация (кнопка "Войти через gomo6")
const { url, verifier } = await oauth.startAuthorization();
sessionStorage.setItem('pkce_verifier', verifier);
window.location.href = url.toString();

// 2. Обработка callback (страница /callback)
const tokens = await oauth.handleCallback(
  window.location.href,
  sessionStorage.getItem('pkce_verifier'),
);

// 3. Получение данных пользователя
const user = await oauth.getUserinfo(tokens.accessToken);
console.log('Привет,', user.name);

// 4. При следующем заходе — автоматический refresh
const token = await oauth.getAccessToken();
// токен будет обновлён, если истёк`

const useOAuthExample = `import { useOAuth } from './useOAuth';

function LoginButton() {
  const { loginWithRedirect, isAuthenticated, user, logout, isLoading } = useOAuth({
    config: {
      clientId: 'app_abc123',
      redirectUri: 'https://myapp.com/callback',
    },
  });

  if (isLoading) return <div>Загрузка...</div>;

  if (isAuthenticated) {
    return (
      <div>
        <img src={user?.picture} alt="" />
        <span>{user?.name}</span>
        <button onClick={logout}>Выйти</button>
      </div>
    );
  }

  return (
    <button onClick={() => loginWithRedirect()}>
      Войти через gomo6
    </button>
  );
}

// Обработка callback
function CallbackPage() {
  const { handleCallback, error, isLoading } = useOAuth({
    config: { clientId: 'app_abc123', redirectUri: 'https://myapp.com/callback' },
    savedVerifier: sessionStorage.getItem('pkce_verifier'),
    savedState: sessionStorage.getItem('oauth_state'),
    callbackUrl: window.location.href,
  });

  if (isLoading) return <div>Вход...</div>;
  if (error) return <div>Ошибка: {error.message}</div>;

  return null; // Редирект на главную
}`

const fullComponentExample = `import { useEffect } from 'react';
import { useOAuth } from './useOAuth';

function Gomo6Auth() {
  const {
    user, isLoading, isAuthenticated,
    loginWithRedirect, logout, getAccessToken,
  } = useOAuth({
    config: {
      clientId: 'app_abc123',
      redirectUri: 'https://myapp.com/callback',
    },
  });

  useEffect(() => {
    if (isAuthenticated) {
      getAccessToken().then(token => {
        if (token) {
          api.setAuthToken(token);
        }
      });
    }
  }, [isAuthenticated]);

  if (isLoading) {
    return <div className="animate-pulse">Загрузка...</div>;
  }

  if (isAuthenticated && user) {
    return (
      <div className="flex items-center gap-3">
        <img
          src={user.picture}
          alt={user.name}
          className="w-10 h-10 rounded-full"
        />
        <div>
          <div className="font-medium">{user.name}</div>
          <div className="text-sm text-gray-500">@{user.preferredUsername}</div>
        </div>
        <button onClick={logout}>Выйти</button>
      </div>
    );
  }

  return (
    <button onClick={() => loginWithRedirect('openid profile email')}>
      Войти через gomo6
    </button>
  );
}`

interface Param {
  name: string
  type: string
  desc: string
}

interface MethodDoc {
  title: string
  desc: string
  params?: Param[]
  returns?: string
  code?: string
  language?: string
}

function ApiMethod({
  title,
  desc,
  params,
  returns,
  children,
}: {
  title: string
  desc: string
  params?: Param[]
  returns?: string
  children?: React.ReactNode
}) {
  const [expanded, setExpanded] = useState(false)

  return (
    <div className="doc-method">
      <button
        type="button"
        className="doc-method-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <div style={{ minWidth: 0 }}>
          <div>
            <span className="doc-method-signature">{title}</span>
            {returns && <span className="doc-method-returns">→ {returns}</span>}
          </div>
          <p className="doc-method-desc">{desc}</p>
        </div>
        <span className="doc-method-plus" aria-hidden="true">{expanded ? '−' : '+'}</span>
      </button>

      {expanded && (
        <div className="doc-method-body">
          {params && params.length > 0 && (
            <div>
              <div className="doc-subtitle">Параметры</div>
              <div className="doc-param-list">
                {params.map((param) => (
                  <div key={param.name} className="doc-param-row">
                    <span className="doc-param-name">{param.name}</span>
                    <span className="doc-param-type">{param.type}</span>
                    <span className="doc-param-desc">{param.desc}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {children}
        </div>
      )}
    </div>
  )
}

const methodGroups: { title: string; items: MethodDoc[] }[] = [
  {
    title: 'Создание и авторизация',
    items: [
      {
        title: 'new OAuthClient(config)',
        desc: 'Создание экземпляра клиента',
        params: [
          { name: 'clientId', type: 'string', desc: 'OAuth client_id (обязательно)' },
          { name: 'clientSecret?', type: 'string', desc: 'Client secret для confidential клиентов' },
          { name: 'redirectUri', type: 'string', desc: 'Redirect URI, зарегистрированный в приложении' },
          { name: 'authorizationBaseUrl?', type: 'string', desc: 'Базовый URL сервера (по умолчанию — текущий origin)' },
          { name: 'storageKey?', type: 'string', desc: 'Префикс хранилища токенов (по умолчанию gomo6_oauth)' },
          { name: 'persistTokens?', type: 'boolean', desc: 'Сохранять токены в localStorage. По умолчанию false — токены живут только в памяти страницы' },
        ],
        code: codeConstructor,
        language: 'typescript',
      },
      {
        title: 'client.createAuthorizeUrl(params)',
        desc: 'Создание URL для редиректа на авторизацию',
        returns: 'URL',
        params: [
          { name: 'scope', type: 'string', desc: 'Scopes через пробел (например, openid profile email)' },
          { name: 'codeChallenge', type: 'string', desc: 'PKCE code challenge' },
          { name: 'codeChallengeMethod?', type: "'S256' | 'plain'", desc: 'Метод PKCE (по умолчанию S256)' },
          { name: 'state?', type: 'string', desc: 'Для CSRF-защиты' },
          { name: 'nonce?', type: 'string', desc: 'Для ID token replay protection' },
        ],
      },
      {
        title: 'client.startAuthorization(params)',
        desc: 'Полный PKCE flow в один вызов',
        returns: 'Promise<{ url: URL; verifier: string }>',
        params: [
          { name: 'scope?', type: 'string', desc: 'По умолчанию openid profile email' },
          { name: 'state?', type: 'string', desc: 'Для CSRF (по умолчанию randomUUID)' },
          { name: 'nonce?', type: 'string', desc: 'Для ID token (по умолчанию randomUUID)' },
        ],
        code: codeStartAuth,
        language: 'typescript',
      },
      {
        title: 'client.handleCallback(callbackUrl, savedVerifier, savedState?)',
        desc: 'Обработка callback — извлекает code, валидирует state, обменивает на токены и сохраняет',
        returns: 'Promise<TokenResponse>',
        params: [
          { name: 'callbackUrl', type: 'string', desc: 'URL callback (по умолчанию window.location.href)' },
          { name: 'savedVerifier', type: 'string', desc: 'Сохранённый PKCE verifier' },
          { name: 'savedState?', type: 'string', desc: 'Сохранённый state для проверки' },
        ],
        code: codeCallback,
        language: 'typescript',
      },
    ],
  },
  {
    title: 'Токены',
    items: [
      {
        title: 'client.exchangeCode(params)',
        desc: 'Обмен authorization code на токены',
        returns: 'Promise<TokenResponse>',
        params: [
          { name: 'code', type: 'string', desc: 'Код из callback URL' },
          { name: 'codeVerifier', type: 'string', desc: 'PKCE verifier (для public клиентов)' },
          { name: 'redirectUri?', type: 'string', desc: 'Redirect URI (по умолчанию из config)' },
        ],
        code: codeExchange,
        language: 'typescript',
      },
      {
        title: 'client.refreshToken(refreshToken, scopes?)',
        desc: 'Обновление access token через refresh token',
        returns: 'Promise<TokenResponse>',
        params: [
          { name: 'refreshToken', type: 'string', desc: 'Refresh token' },
          { name: 'scopes?', type: 'string', desc: 'Опционально — новые scopes' },
        ],
      },
      {
        title: 'client.revokeToken(params)',
        desc: 'Отзыв токена',
        returns: 'Promise<void>',
        params: [
          { name: 'token', type: 'string', desc: 'Access или refresh token' },
          { name: 'tokenTypeHint?', type: "'access_token' | 'refresh_token'", desc: 'Подсказка типа токена' },
        ],
      },
      {
        title: 'client.getAccessToken()',
        desc: 'Получение валидного access token с авто-refresh',
        returns: 'Promise<string | null>',
        code: codeGetToken,
        language: 'typescript',
      },
      {
        title: 'client.hasValidAccessToken(leewaySeconds?)',
        desc: 'Проверка валидности сохранённого access token',
        returns: 'boolean',
      },
      {
        title: 'client.saveTokens() / loadTokens() / clearTokens()',
        desc: 'Управление токенами. По умолчанию хранятся только в памяти (безопасно от XSS); localStorage используется лишь при persistTokens: true',
        returns: 'void | TokenStore | null',
      },
    ],
  },
  {
    title: 'Профиль и OpenID',
    items: [
      {
        title: 'client.getUserinfo(accessToken)',
        desc: 'Получение информации о пользователе',
        returns: 'Promise<UserInfoResponse>',
        params: [{ name: 'accessToken', type: 'string', desc: 'Валидный access token' }],
        code: codeUserinfo,
        language: 'typescript',
      },
      {
        title: 'client.fetchOpenIDConfig()',
        desc: 'Загрузка OpenID Connect discovery configuration',
        returns: 'Promise<OpenIDConfiguration>',
      },
      {
        title: 'client.introspectToken(params, accessToken?)',
        desc: 'Интроспекция токена (RFC 7662)',
        returns: 'Promise<IntrospectResponse>',
        params: [
          { name: 'token', type: 'string', desc: 'Токен для проверки' },
          { name: 'tokenTypeHint?', type: 'string', desc: 'access_token или refresh_token' },
          { name: 'accessToken?', type: 'string', desc: 'Bearer token ресурс-сервера' },
        ],
      },
    ],
  },
]

export const OAuthClientLibrary = () => {
  return (
    <DocPage>
      <PageHeader
        eyebrow="OAuth 2.0"
        title="TypeScript-клиент"
        description="Browser-native OAuth 2.0 + OpenID Connect клиент на Web Crypto API. Полноценный клиент без единой внешней зависимости; токены по умолчанию хранятся только в памяти, плюс React hook для быстрой интеграции."
        meta={
          <>
            <Badge tone="accent">Zero dependencies</Badge>
            <Badge>PKCE S256</Badge>
            <Badge>Auto-refresh</Badge>
          </>
        }
      />

      <div className="doc-grid cols-3">
        <Panel>
          <div className="doc-card-kicker">Зависимости</div>
          <h3 className="doc-card-title">Чистый TypeScript</h3>
          <p className="doc-card-text">Web Crypto API, без npm-пакетов и сборщиков.</p>
        </Panel>
        <Panel>
          <div className="doc-card-kicker">PKCE</div>
          <h3 className="doc-card-title">S256 из коробки</h3>
          <p className="doc-card-text">Авто-генерация code verifier и code challenge.</p>
        </Panel>
        <Panel>
          <div className="doc-card-kicker">Токены</div>
          <h3 className="doc-card-title">Автоматический refresh</h3>
          <p className="doc-card-text">Продление access token до истечения срока.</p>
        </Panel>
      </div>

      <Section
        title="Установка"
        lead={<>Скопируйте файл <InlineCode>oauth.ts</InlineCode> в проект — устанавливать npm-пакеты не нужно.</>}
      >
        <Panel>
          <div className="doc-subtitle">Быстрый старт</div>
          <CodeBlock language="typescript" code={quickStartCode} />
        </Panel>
      </Section>

      <Section title="OAuthClient API">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
          {methodGroups.map((group) => (
            <div key={group.title}>
              <h3 className="doc-section-title" style={{ fontSize: '1.05rem', marginBottom: 12 }}>{group.title}</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {group.items.map((item) => (
                  <ApiMethod
                    key={item.title}
                    title={item.title}
                    desc={item.desc}
                    params={item.params ? [...item.params] : undefined}
                    returns={item.returns}
                  >
                    {'code' in item && item.code && (
                      <CodeBlock language={'language' in item && item.language ? item.language : 'typescript'} code={item.code} />
                    )}
                  </ApiMethod>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Утилиты PKCE">
        <p className="doc-section-lead">Отдельные функции для генерации PKCE, если вы предпочитаете свой flow:</p>
        <div className="doc-grid cols-2">
          <Panel>
            <div className="doc-subtitle">generateCodeVerifier() → string</div>
            <p className="doc-card-text">Генерирует криптографически случайный code verifier (RFC 7636, 48 байт → 64 символа base64url).</p>
          </Panel>
          <Panel>
            <div className="doc-subtitle">generateCodeChallenge(verifier) → Promise&lt;string&gt;</div>
            <p className="doc-card-text">Вычисляет S256 code challenge из verifier через Web Crypto API (SHA-256).</p>
          </Panel>
        </div>
      </Section>

      <Section title="Утилиты JWT">
        <div className="doc-grid cols-3">
          {[
            { name: 'decodeJWT<T>(token)', returns: 'T | null', desc: 'Декодирует JWT payload без проверки подписи' },
            { name: 'isJWTExpired(token, leeway?)', returns: 'boolean', desc: 'Проверяет, истёк ли токен по exp claim (leeway 30s)' },
            { name: 'getJWTId(token)', returns: 'string | null', desc: 'Извлекает jti (JWT ID) из токена' },
          ].map((item) => (
            <Panel key={item.name}>
              <div className="doc-subtitle"><InlineCode>{item.name}</InlineCode></div>
              <p className="doc-card-text"><InlineCode>{item.returns}</InlineCode> — {item.desc}</p>
            </Panel>
          ))}
        </div>
      </Section>

      <Section
        title="useOAuth React Hook"
        lead="React hook для удобной интеграции OAuth: управляет состоянием, автоматически загружает токены, обрабатывает callback и обновляет профиль пользователя."
      >
        <CodeBlock language="tsx" code={useOAuthExample} />

        <div style={{ marginTop: 8 }}>
          <h3 className="doc-section-title" style={{ fontSize: '1.05rem', marginBottom: 10 }}>Параметры хука</h3>
          <div className="doc-table-wrap">
            <table className="doc-table">
              <thead>
                <tr><th>Параметр</th><th>Тип</th><th>Описание</th></tr>
              </thead>
              <tbody>
                {[
                  ['config', 'OAuthClientConfig', 'Конфигурация клиента'],
                  ['autoLoad?', 'boolean', 'Авто-загрузка токенов (по умолчанию true)'],
                  ['callbackUrl?', 'string', 'URL для обработки callback'],
                  ['savedVerifier?', 'string', 'Сохранённый PKCE verifier'],
                  ['savedState?', 'string', 'Сохранённый state для проверки'],
                ].map(([name, type, desc]) => (
                  <tr key={name}>
                    <td><code>{name}</code></td>
                    <td><code style={{ background: 'transparent', border: 0, padding: 0, color: 'var(--text-muted)' }}>{type}</code></td>
                    <td>{desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <h3 className="doc-section-title" style={{ fontSize: '1.05rem', marginBottom: 10 }}>Возвращаемые значения</h3>
          <div className="doc-grid cols-2">
            {[
              ['client', 'OAuthClient', 'Экземпляр клиента'],
              ['accessToken', 'string | null', 'Текущий access token'],
              ['refreshToken', 'string | null', 'Refresh token'],
              ['idToken', 'string | null', 'OpenID ID token'],
              ['user', 'UserInfoResponse | null', 'Данные пользователя'],
              ['isAuthenticated', 'boolean', 'Авторизован ли пользователь'],
              ['isLoading', 'boolean', 'Загрузка состояния'],
              ['isExpired', 'boolean', 'Токен истёк'],
              ['error', 'OAuthError | null', 'Последняя ошибка'],
              ['loginWithRedirect()', 'Promise<URL>', 'Начать авторизацию'],
              ['handleCallback()', 'Promise<void>', 'Обработать callback'],
              ['logout()', 'void', 'Выйти'],
              ['getAccessToken()', 'Promise<string | null>', 'Получить токен (с refresh)'],
              ['refresh()', 'Promise<void>', 'Принудительно обновить'],
            ].map(([name, type, desc]) => (
              <div key={name} className="doc-card" style={{ padding: '11px 14px', display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '6px 10px' }}>
                <InlineCode>{name}</InlineCode>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>{type}</span>
                <span style={{ color: 'var(--text-dim)', fontSize: '0.78rem' }}>— {desc}</span>
              </div>
            ))}
          </div>
        </div>
      </Section>

      <Section title="Singleton Factory">
        <div className="doc-grid cols-2">
          <Panel>
            <div className="doc-subtitle"><InlineCode>createOAuthClient(config)</InlineCode></div>
            <p className="doc-card-text">Создаёт и сохраняет глобальный экземпляр OAuthClient.</p>
          </Panel>
          <Panel>
            <div className="doc-subtitle"><InlineCode>getOAuthClient()</InlineCode></div>
            <p className="doc-card-text">Возвращает глобальный экземпляр. Throws, если не инициализирован.</p>
          </Panel>
        </div>
      </Section>

      <Section title="Обработка ошибок" lead={<>Все ошибки типизированы как <InlineCode>OAuthError</InlineCode>:</>}>
        <CodeBlock language="typescript" code={codeError} />
      </Section>

      <Section title="Полный пример компонента" lead="Готовый React-компонент с логином через gomo6:">
        <CodeBlock language="tsx" code={fullComponentExample} />
      </Section>
    </DocPage>
  )
}
