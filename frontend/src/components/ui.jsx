import { Link } from 'react-router-dom';

/** Brand mark: gradient ring with an "M" check, plus the wordmark. */
export function BrandMark({ size = 38 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <defs>
        <linearGradient id="mw-mark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8B6CF9" />
          <stop offset="1" stopColor="#4A2FC0" />
        </linearGradient>
        <linearGradient id="mw-mark-accent" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#2F6BFF" />
          <stop offset="1" stopColor="#17B6DE" />
        </linearGradient>
      </defs>
      <circle cx="24" cy="24" r="21" fill="none" stroke="url(#mw-mark)" strokeWidth="5" />
      <path d="M13 31V17l11 11 11-11v14" fill="none" stroke="url(#mw-mark)" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="24" cy="28" r="3.2" fill="url(#mw-mark-accent)" />
    </svg>
  );
}

export function Brand({ to = '/', sub = 'Sales Coach' }) {
  return (
    <Link to={to} className="mw-brand" aria-label="Mera Work Sales Coach home">
      <BrandMark />
      <span className="mw-brand-word">
        <b>mera work</b>
        <span>{sub}</span>
      </span>
    </Link>
  );
}

/**
 * Page title block. `accent` is the part of the title shown in the blue→cyan gradient,
 * e.g. <PageHeader title="Team" accent="readiness" />.
 */
export function PageHeader({ eyebrow, title, accent, subtitle, extra, breadcrumb }) {
  return (
    <>
      {breadcrumb}
      <div className="mw-page-head">
        <div>
          {eyebrow && <div className="mw-eyebrow">{eyebrow}</div>}
          <h1 className="mw-page-title">
            {title}
            {accent && <> <span className="mw-gradient-text">{accent}</span></>}
          </h1>
          {subtitle && <p className="mw-page-sub">{subtitle}</p>}
        </div>
        {extra && <div>{extra}</div>}
      </div>
    </>
  );
}

export function IconTile({ icon, color = 'violet', small = false }) {
  return <span className={`mw-icon-tile mw-tile-${color}${small ? ' sm' : ''}`}>{icon}</span>;
}

export function StatTile({ icon, color, value, label, loading }) {
  return (
    <div className="mw-stat">
      {icon && <IconTile icon={icon} color={color} />}
      <div style={{ minWidth: 0 }}>
        <div className="mw-stat-value">{loading ? '…' : value}</div>
        <div className="mw-stat-label">{label}</div>
      </div>
    </div>
  );
}

/** Split-screen shell for login, sign-up and other public screens. */
export function AuthShell({ children, title, accent, lead, features = [] }) {
  return (
    <div className="mw-auth">
      <aside className="mw-auth-side">
        <Brand to="/login" />
        <div>
          <h1>
            {title} <span className="mw-gradient-text">{accent}</span>
          </h1>
          {lead && <p className="lead">{lead}</p>}
          {features.length > 0 && (
            <div className="mw-auth-feats">
              {features.map((f) => (
                <div key={f.title} className="mw-auth-feat">
                  <IconTile icon={f.icon} color={f.color} small />
                  <div className="mw-auth-feat-text">
                    <b>{f.title}</b>
                    <span>{f.text}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="mw-auth-foot">© {new Date().getFullYear()} Mera Work · Sales Coach</div>
      </aside>
      <main className="mw-auth-main">
        <div className="mw-auth-card">{children}</div>
      </main>
    </div>
  );
}
