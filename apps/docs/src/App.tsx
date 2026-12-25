import { useEffect, useState } from "react";
import { BrowserRouter, Link, Route, Routes, useLocation } from "react-router-dom";
import { Landing } from "./pages/Landing";
import { OAuthOverview } from "./pages/OAuthOverview";
import { OAuthAuthorization } from "./pages/OAuthAuthorization";
import { OAuthTokens } from "./pages/OAuthTokens";
import { OAuthUserinfo } from "./pages/OAuthUserinfo";
import { OAuthClientLibrary } from "./pages/OAuthClientLibrary";
import { OAuthReference } from "./pages/OAuthReference";
import { BotApi } from "./pages/BotApi";
import { ThemeProvider } from "./contexts/ThemeContext";
import { lazy, Suspense } from "react";

const RestApiReference = lazy(() => import("./pages/RestApiReference"));

interface NavItem {
  path: string;
  label: string;
  badge?: string;
}

interface NavSection {
  label: string;
  items: NavItem[];
}

const navSections: NavSection[] = [
  {
    label: "Боты",
    items: [{ path: "/bots", label: "Bot API и SDK", badge: "NEW" }],
  },
  {
    label: "OAuth 2.0",
    items: [
      { path: "/oauth", label: "Обзор" },
      { path: "/oauth/authorization", label: "Авторизация" },
      { path: "/oauth/tokens", label: "Токены" },
      { path: "/oauth/userinfo", label: "Данные пользователя" },
      { path: "/oauth/client-library", label: "TypeScript-клиент" },
      { path: "/oauth/reference", label: "Справочник" },
    ],
  },
  {
    label: "REST API",
    items: [{ path: "/rest-api", label: "API Reference" }],
  },
];

function hostFor(subdomain: string) {
  const host =
    typeof window !== "undefined"
      ? window.location.hostname.replace(/^(docs|dev|www)\./, "")
      : "gomo6.wtf";
  return `${window.location.protocol}//${subdomain}.${host}`;
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const location = useLocation();

  return (
    <aside className="doc-sidebar">
      <Link to="/" className="doc-brand" onClick={onNavigate}>
        <span className="doc-brand-name">gomo6</span>
        <span className="doc-brand-sub">docs</span>
      </Link>

      <nav className="doc-nav" aria-label="Документация">
        {navSections.map((section) => (
          <div key={section.label}>
            <div className="doc-nav-label">{section.label}</div>
            <div className="doc-nav-items">
              {section.items.map((item) => {
                const active = location.pathname === item.path;
                return (
                  <Link
                    key={item.path}
                    to={item.path}
                    onClick={onNavigate}
                    className={`doc-nav-link${active ? " is-active" : ""}`}
                    aria-current={active ? "page" : undefined}
                  >
                    <span>{item.label}</span>
                    {item.badge && <span className="doc-nav-badge">{item.badge}</span>}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="doc-sidebar-footer">
        <a href={hostFor("dev") + "/"} target="_blank" rel="noopener noreferrer">
          Dev Dashboard <span aria-hidden="true">↗</span>
        </a>
        <a
          href="https://github.com/elcrazycol/gomo6.2"
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub <span aria-hidden="true">↗</span>
        </a>
      </div>
    </aside>
  );
}

function PageContainer({ children }: { children: React.ReactNode }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  return (
    <div className="doc-shell">
      <div className="doc-sidebar-desktop">
        <Sidebar />
      </div>

      {menuOpen && (
        <button
          type="button"
          className="doc-drawer-backdrop"
          aria-label="Закрыть меню"
          onClick={() => setMenuOpen(false)}
        />
      )}
      <div
        id="docs-mobile-drawer"
        className={`doc-mobile-drawer${menuOpen ? " is-open" : ""}`}
        aria-hidden={!menuOpen}
      >
        <Sidebar onNavigate={() => setMenuOpen(false)} />
      </div>

      <header className="doc-mobile-header">
        <Link to="/" className="doc-brand" style={{ padding: 0 }}>
          <span className="doc-brand-name">gomo6</span>
          <span className="doc-brand-sub">docs</span>
        </Link>
        <button
          type="button"
          className="doc-mobile-menu-btn"
          aria-expanded={menuOpen}
          aria-controls="docs-mobile-drawer"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? "Закрыть" : "Меню"}
        </button>
      </header>

      <main className="doc-main">
        <div className="doc-main-inner">{children}</div>
      </main>
    </div>
  );
}

function AppContent() {
  return (
    <Routes>
      <Route path="/" element={<PageContainer><Landing /></PageContainer>} />
      <Route
        path="/rest-api"
        element={
          <Suspense
            fallback={
              <div className="doc-shell" style={{ display: "grid", placeItems: "center" }}>
                <span style={{ color: "var(--text-muted)", fontFamily: "var(--mono)", fontSize: 12 }}>
                  Загрузка API Reference…
                </span>
              </div>
            }
          >
            <RestApiReference />
          </Suspense>
        }
      />
      <Route path="/bots" element={<PageContainer><BotApi /></PageContainer>} />
      <Route path="/oauth" element={<PageContainer><OAuthOverview /></PageContainer>} />
      <Route path="/oauth/authorization" element={<PageContainer><OAuthAuthorization /></PageContainer>} />
      <Route path="/oauth/tokens" element={<PageContainer><OAuthTokens /></PageContainer>} />
      <Route path="/oauth/userinfo" element={<PageContainer><OAuthUserinfo /></PageContainer>} />
      <Route path="/oauth/client-library" element={<PageContainer><OAuthClientLibrary /></PageContainer>} />
      <Route path="/oauth/reference" element={<PageContainer><OAuthReference /></PageContainer>} />
    </Routes>
  );
}

function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <AppContent />
      </BrowserRouter>
    </ThemeProvider>
  );
}

export default App;
