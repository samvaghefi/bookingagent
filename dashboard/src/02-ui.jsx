// ── Primitives ────────────────────────────────────────────────────────────────
function Spinner() {
  return <div className="spinner-wrap"><div className="spinner" role="status" aria-label="Loading"></div></div>;
}

function Card({ title, description, action, children, footer, flush, className = '', badge }) {
  return (
    <section className={`card ${className}`}>
      {(title || action) && (
        <div className="card-head">
          <div>
            {title && <h2 className="card-title">{title}{badge}</h2>}
            {description && <p className="card-desc">{description}</p>}
          </div>
          {action && <div className="row">{action}</div>}
        </div>
      )}
      {children !== undefined && children !== null && children !== false && (
        <div className={flush ? 'card-body card-body--flush' : 'card-body'}>{children}</div>
      )}
      {footer && <div className="card-foot">{footer}</div>}
    </section>
  );
}

function Field({ label, hint, error, optional, htmlFor, children, className = '' }) {
  return (
    <div className={`field ${className}`}>
      {label && (
        <label className="field-label" htmlFor={htmlFor}>
          {label}{optional && <span className="optional"> (optional)</span>}
        </label>
      )}
      {children}
      {error ? <p className="field-error">{error}</p> : hint ? <p className="field-hint">{hint}</p> : null}
    </div>
  );
}

function Switch({ checked, onChange, disabled, label, id }) {
  return (
    // A <label>, so a click anywhere on the switch toggles it
    <label className="switch">
      <input type="checkbox" role="switch" id={id} aria-label={label} checked={!!checked} disabled={disabled}
        onChange={e => onChange(e.target.checked)} />
      <span className="switch-track" aria-hidden="true"></span>
    </label>
  );
}

function SwitchRow({ title, description, checked, onChange, disabled, id }) {
  return (
    <div className="switch-row">
      <div className="switch-row-text">
        <label className="switch-row-title" htmlFor={id}>{title}</label>
        {description && <p className="field-hint">{description}</p>}
      </div>
      <Switch id={id} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );
}

function Notice({ type = 'info', children }) {
  const icon = type === 'error' || type === 'warn' ? 'alert' : type === 'success' ? 'check' : 'info';
  return <div className={`notice notice--${type}`}><Icon name={icon} /><div>{children}</div></div>;
}

function EmptyState({ icon = 'calendar', title, sub, action }) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><Icon name={icon} /></div>
      <div className="empty-title">{title}</div>
      {sub && <p className="empty-sub">{sub}</p>}
      {action}
    </div>
  );
}

function Modal({ title, children, actions, onClose }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" onMouseDown={e => e.stopPropagation()}>
        <div className="modal-body">
          <h2 className="modal-title" id="modal-title">{title}</h2>
          <div className="modal-text">{children}</div>
        </div>
        <div className="modal-actions">{actions}</div>
      </div>
    </div>
  );
}

function ConfirmDialog({ title, children, confirmLabel, cancelLabel = 'Cancel', danger = true, busy, onConfirm, onCancel }) {
  return (
    <Modal title={title} onClose={onCancel} actions={<>
      <button className="btn btn--secondary" onClick={onCancel} disabled={busy}>{cancelLabel}</button>
      <button className={`btn ${danger ? 'btn--danger' : 'btn--primary'}`} onClick={onConfirm} disabled={busy} autoFocus>
        {busy ? 'Working…' : confirmLabel}
      </button>
    </>}>
      {children}
    </Modal>
  );
}

function SaveStatus({ status }) {
  if (!status) return null;
  return (
    <span className={`status status--${status.type}`} role="status">
      {status.type === 'success' && <Icon name="check" />}
      {status.text}
    </span>
  );
}

// Inline "Saved" / error message that clears itself.
function useStatus() {
  const [status, setStatus] = useState(null);
  const timer = useRef(null);
  const set = useCallback((type, text) => {
    clearTimeout(timer.current);
    setStatus(type ? { type, text } : null);
    if (type === 'success') timer.current = setTimeout(() => setStatus(null), 3000);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [status, set];
}

// Tracks whether a value has changed since it was last saved.
function useDirty(value) {
  const baseline = useRef(JSON.stringify(value));
  const dirty = JSON.stringify(value) !== baseline.current;
  const markSaved = useCallback(v => { baseline.current = JSON.stringify(v); }, []);
  return [dirty, markSaved];
}

function SaveFooter({ saving, status, dirty, onSave, label = 'Save changes', disabled }) {
  return (
    <>
      {status ? <SaveStatus status={status} /> : dirty ? <span className="status muted small" style={{ marginRight: 'auto', fontWeight: 400 }}>Unsaved changes</span> : null}
      <button className="btn btn--primary" onClick={onSave} disabled={saving || disabled}>
        {saving ? 'Saving…' : label}
      </button>
    </>
  );
}

function StatusBadge({ status }) {
  if (!status) return <span className="muted">-</span>;
  const s = String(status).toLowerCase();
  const tone = { confirmed: 'green', booked: 'green', completed: 'blue', pending: 'amber', cancelled: 'red', canceled: 'red', 'no-show': 'red', no_show: 'red' }[s] || '';
  return <span className={`badge ${tone ? 'badge--' + tone : ''}`}>{capitalize(s.replace(/[_-]/g, ' '))}</span>;
}

function DepositBadge({ status }) {
  if (!status || status === 'none') return null;
  const map = {
    pending: { tone: 'amber', label: 'Deposit pending' },
    secured: { tone: 'green', label: 'Deposit secured' },
    charged: { tone: 'red', label: 'Deposit charged' },
    waived:  { tone: '', label: 'Deposit waived' },
  };
  const s = map[status];
  if (!s) return null;
  return <span className={`badge ${s.tone ? 'badge--' + s.tone : ''}`}>{s.label}</span>;
}

function PaymentBadge({ booking: b }) {
  const amt = b.payment_amount ? ' ' + fmtMoney(b.payment_amount / 100, 2) : '';
  const map = {
    paid:          { tone: 'green', label: `Paid online${amt}` },
    pending:       { tone: 'amber', label: b.payment_required ? 'Awaiting payment' : 'Payment started' },
    pay_in_person: { tone: '',      label: 'Pay at shop' },
    refunded:      { tone: '',      label: `Refunded${amt}` },
  };
  const s = map[b.payment_status];
  if (!s) return null;
  return <span className={`badge ${s.tone ? 'badge--' + s.tone : ''}`}>{s.label}</span>;
}

// ── Sidebar & top bar ─────────────────────────────────────────────────────────
const NAV = [
  { group: 'Your shop', items: [
    { id: 'home',     label: 'Dashboard', icon: 'home' },
    { id: 'bookings', label: 'Bookings',  icon: 'calendar' },
    { id: 'queue',    label: 'Walk-ins',  icon: 'queue' },
    { id: 'clients',  label: 'Clients',   icon: 'users' },
  ]},
  { group: 'Account', items: [
    { id: 'settings',   label: 'Settings',     icon: 'settings' },
    { id: 'billing',    label: 'Billing',      icon: 'card' },
    { id: 'onboarding', label: 'Setup wizard', icon: 'sparkle' },
  ]},
];

const PAGE_PARENT = { client: 'clients' };
const STAFF_PAGES = ['bookings', 'queue', 'clients', 'client'];
const navFor = staff => staff
  ? [{ group: 'Your shop', items: NAV[0].items.filter(i => STAFF_PAGES.includes(i.id)) }]
  : NAV;

function Sidebar({ page, go, business, open, onClose, queueCount }) {
  const active = PAGE_PARENT[page] || page;
  const plan = PLAN_LABELS[business?.plan] || '';
  return (
    <>
      {open && <div className="sidebar-scrim" onClick={onClose} aria-hidden="true"></div>}
      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main">
        <div className="sidebar-logo">
          <a href={isStaff() ? '#/bookings' : '#/home'} aria-label="Dashboard home" onClick={e => { e.preventDefault(); go(isStaff() ? 'bookings' : 'home'); }}>
            <img src="/dashboard/brand/bimblyai-logo-primary.svg" alt="Bimblyai" width="133" height="32" />
          </a>
        </div>
        <nav className="sidebar-nav">
          {navFor(isStaff()).map(group => (
            <React.Fragment key={group.group}>
              <div className="nav-group-label">{group.group}</div>
              {group.items.map(item => (
                <button
                  key={item.id}
                  className={`nav-item ${active === item.id ? 'active' : ''}`}
                  aria-current={active === item.id ? 'page' : undefined}
                  onClick={() => go(item.id)}
                >
                  <Icon name={item.icon} />
                  {item.label}
                  {item.id === 'queue' && queueCount > 0 && <span className="nav-count" aria-label={`${queueCount} waiting`}>{queueCount}</span>}
                </button>
              ))}
            </React.Fragment>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="avatar" aria-hidden="true">{initials(isStaff() ? VIEWER.name : business?.name)}</div>
          <div className="sidebar-biz">
            <div className="sidebar-biz-name">{isStaff() ? VIEWER.name : (business?.name || 'Your business')}</div>
            {isStaff()
              ? <div className="sidebar-biz-plan">{business?.name}</div>
              : plan && <div className="sidebar-biz-plan">{plan} plan</div>}
          </div>
          <button
            className="btn btn--ghost btn--icon btn--sm"
            title="Sign out"
            aria-label="Sign out"
            onClick={() => {
              localStorage.removeItem('bimbly_token');
              window.location.href = API_BASE + '/auth/logout';
            }}
          >
            <Icon name="logout" />
          </button>
        </div>
      </aside>
    </>
  );
}

function TopBar({ title, onMenu }) {
  const today = new Date().toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  return (
    <header className="topbar">
      <button className="btn btn--ghost btn--icon topbar-menu" onClick={onMenu} aria-label="Open menu">
        <Icon name="menu" />
      </button>
      <h1 className="topbar-title">{title}</h1>
      <span className="topbar-date">{today}</span>
    </header>
  );
}

// ── Charts ────────────────────────────────────────────────────────────────────
function BarChart({ data, empty = 'No bookings yet' }) {
  if (!data || !data.length || data.every(d => !d.count)) return <p className="empty-inline">{empty}</p>;
  const max = Math.max(...data.map(d => d.count), 1);
  return (
    <div className="bar-chart">
      {data.map((item, i) => (
        <div key={i} className="bar-row">
          <div className="bar-label" title={item.label}>{item.label}</div>
          <div className="bar-track"><div className="bar-fill" style={{ width: `${(item.count / max) * 100}%` }}></div></div>
          <div className="bar-count">{item.count}</div>
        </div>
      ))}
    </div>
  );
}

function StatCard({ icon, label, value, sub }) {
  return (
    <div className="card stat-card">
      <div className="stat-label"><Icon name={icon} />{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}
