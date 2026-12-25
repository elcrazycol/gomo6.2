import { DocPage, PageHeader, Section, Callout, Panel, InlineCode, Badge } from '../components/Doc'
import { CodeBlock } from '../components/CodeBlock'

const curlAuthorize = `# Откройте в браузере:
http://localhost:8080/oauth/authorize?response_type=code&client_id=app_abc123&redirect_uri=https://myapp.com/callback&scope=openid+profile+email&state=xyz789`

const curlToken = `curl -X POST http://localhost:8080/oauth/token \\
  -H "Content-Type: application/x-www-form-urlencoded" \\
  -d "grant_type=authorization_code" \\
  -d "code=AUTHORIZATION_CODE" \\
  -d "redirect_uri=https://myapp.com/callback" \\
  -d "client_id=app_abc123" \\
  -d "client_secret=secret_xyz"`

const pkceCode = `// Генерация PKCE
async function generatePKCE() {
  const verifier = generateRandomString(64);
  const encoder = new TextEncoder();
  const data = encoder.encode(verifier);
  const hash = await crypto.subtle.digest('SHA-256', data);
  const challenge = btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  return { verifier, challenge };
}`

const tokenResponse = `{
  "access_token": "eyJhbGciOiJIUzI1NiIs...",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "rt_abc123...",
  "id_token": "eyJhbGciOiJIUzI1NiIs...",
  "scope": "openid profile email"
}`

const steps = [
  { step: '01', title: 'Редирект', desc: 'Пользователь нажимает «Войти через gomo6»' },
  { step: '02', title: 'Подтверждение', desc: 'Пользователь подтверждает доступ на consent screen' },
  { step: '03', title: 'Callback', desc: 'Вы получаете authorization code' },
  { step: '04', title: 'Токены', desc: 'Обмениваете code на access + refresh токены' },
]

const ParamRow = ({ name, value, desc, required }: { name: string; value: string; desc: string; required?: boolean }) => (
  <div className="doc-param-row">
    <span className="doc-param-name">
      {name}
      {required && <span style={{ color: 'var(--red)', marginLeft: 4 }}>*</span>}
    </span>
    <span className="doc-param-type">{value}</span>
    <span className="doc-param-desc">{desc}</span>
  </div>
)

export const OAuthAuthorization = () => {
  return (
    <DocPage>
      <PageHeader
        eyebrow="OAuth 2.0"
        title="Авторизация"
        description="Authorization Code flow с поддержкой PKCE. Подходит для серверных приложений, SPA и мобильных клиентов."
        meta={
          <>
            <Badge tone="accent">Authorization Code</Badge>
            <Badge>PKCE S256</Badge>
          </>
        }
      />

      <Section title="Как это работает">
        <ol className="doc-steps-grid cols-4">
          {steps.map((item) => (
            <li key={item.step} className="doc-step-card">
              <div className="doc-step-num">{item.step}</div>
              <div className="doc-step-title" style={{ marginTop: 8 }}>{item.title}</div>
              <p className="doc-step-text">{item.desc}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section
        title="1. Редирект на авторизацию"
        lead="Создайте ссылку «Войти через gomo6» на вашем сайте. Пользователь будет перенаправлен на consent screen gomo6."
      >
        <CodeBlock language="http" code={curlAuthorize} />
        <div className="doc-table-wrap" style={{ padding: '14px 16px' }}>
          <div className="doc-subtitle">Параметры запроса</div>
          <div className="doc-param-list">
            <ParamRow name="response_type" value="code" desc="Всегда authorization_code" required />
            <ParamRow name="client_id" value="app_abc123" desc="ID вашего приложения из Dev Dashboard" required />
            <ParamRow name="redirect_uri" value="https://myapp.com/callback" desc="Должен быть в списке разрешённых URI приложения" required />
            <ParamRow name="scope" value="openid profile email" desc="Через пробел. openid обязателен" required />
            <ParamRow name="state" value="xyz789" desc="Случайная строка для CSRF-защиты (рекомендуется)" />
            <ParamRow name="code_challenge" value="E9Melhoa..." desc="PKCE challenge (для public клиентов — обязательно)" />
            <ParamRow name="code_challenge_method" value="S256" desc="Метод PKCE. S256 или plain" />
          </div>
        </div>
      </Section>

      <Section title="2. PKCE (Proof Key for Code Exchange)">
        <Callout tone="warn" title="Обязательно для public клиентов">
          <p>
            Если ваше приложение не может безопасно хранить <InlineCode>client_secret</InlineCode> (SPA,
            мобильные), используйте PKCE. Наша клиентская библиотека поддерживает PKCE «из коробки».
          </p>
        </Callout>
        <ol className="doc-steps">
          <li className="doc-step">
            <span className="doc-step-num">01</span>
            <div>
              <h3 className="doc-step-title">Сгенерируйте code_verifier</h3>
              <p className="doc-step-text">Случайная строка 43–128 символов (a-z, A-Z, 0-9, -, _, ~, .,)</p>
            </div>
          </li>
          <li className="doc-step">
            <span className="doc-step-num">02</span>
            <div>
              <h3 className="doc-step-title">Вычислите code_challenge</h3>
              <p className="doc-step-text">SHA-256(code_verifier) в base64url-формате</p>
            </div>
          </li>
          <li className="doc-step">
            <span className="doc-step-num">03</span>
            <div>
              <h3 className="doc-step-title">Сохраните verifier</h3>
              <p className="doc-step-text">Передайте challenge в authorize endpoint, а verifier сохраните для обмена кода</p>
            </div>
          </li>
        </ol>
        <CodeBlock language="javascript" code={pkceCode} />
      </Section>

      <Section
        title="3. Обмен кода на токены"
        lead="После подтверждения пользователем вы получите code в callback URL. Обменяйте его на access token и refresh token."
      >
        <CodeBlock language="bash" code={curlToken} />
        <Panel>
          <div className="doc-subtitle">Ответ</div>
          <pre className="doc-code" style={{ margin: 0, padding: '14px 16px', overflowX: 'auto' }}>
            <code style={{ fontFamily: 'var(--mono)', fontSize: '0.78rem', lineHeight: 1.7, color: '#d5dce3' }}>{tokenResponse}</code>
          </pre>
        </Panel>
        <div className="doc-grid cols-2">
          <Panel>
            <div className="doc-subtitle">Параметры запроса</div>
            <ul className="doc-list">
              <li><InlineCode>grant_type</InlineCode> — <InlineCode>authorization_code</InlineCode></li>
              <li><InlineCode>code</InlineCode> — код из callback</li>
              <li><InlineCode>redirect_uri</InlineCode> — должен совпадать с authorize</li>
              <li><InlineCode>client_id</InlineCode> — ID приложения</li>
              <li><InlineCode>client_secret</InlineCode> — для confidential клиентов</li>
              <li><InlineCode>code_verifier</InlineCode> — для PKCE (public клиенты)</li>
            </ul>
          </Panel>
          <Panel>
            <div className="doc-subtitle">Ответ</div>
            <ul className="doc-list is-accent">
              <li><InlineCode>access_token</InlineCode> — JWT, срок 1 час</li>
              <li><InlineCode>refresh_token</InlineCode> — для обновления</li>
              <li><InlineCode>id_token</InlineCode> — JWT с информацией о пользователе</li>
              <li><InlineCode>expires_in</InlineCode> — срок в секундах</li>
            </ul>
          </Panel>
        </div>
      </Section>
    </DocPage>
  )
}
