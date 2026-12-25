import type { ReactNode } from "react";

export function DocPage({ children }: { children: ReactNode }) {
  return <div className="doc-page">{children}</div>;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  meta,
}: {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <header className="page-head">
      {eyebrow && <div className="eyebrow">{eyebrow}</div>}
      <h1 className="page-title">{title}</h1>
      {description && <p className="page-description">{description}</p>}
      {meta && <div className="doc-meta-row">{meta}</div>}
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Section({
  id,
  title,
  lead,
  children,
}: {
  id?: string;
  title?: string;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="doc-section">
      {title && <h2 className="doc-section-title">{title}</h2>}
      {lead && <p className="doc-section-lead">{lead}</p>}
      {children}
    </section>
  );
}

export function Panel({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`doc-card${className ? ` ${className}` : ""}`}>{children}</div>;
}

export function Callout({
  tone = "info",
  title,
  children,
}: {
  tone?: "info" | "warn" | "danger" | "success" | "quiet";
  title?: string;
  children: ReactNode;
}) {
  const toneClass = tone === "info" ? "" : ` is-${tone}`;
  return (
    <div className={`doc-callout${toneClass}`}>
      {title && <div className="doc-callout-title">{title}</div>}
      {children}
    </div>
  );
}

export function Badge({
  children,
  tone = "default",
}: {
  children: ReactNode;
  tone?: "default" | "accent" | "amber";
}) {
  const toneClass = tone === "default" ? "" : ` is-${tone}`;
  return <span className={`doc-tag${toneClass}`}>{children}</span>;
}

export function InlineCode({ children }: { children: ReactNode }) {
  return <code className="doc-inline-code">{children}</code>;
}

export function BulletList({
  items,
  accent = false,
}: {
  items: ReactNode[];
  accent?: boolean;
}) {
  return (
    <ul className={`doc-list${accent ? " is-accent" : ""}`}>
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}
