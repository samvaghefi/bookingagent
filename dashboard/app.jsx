'use strict';

const { useState, useEffect, useCallback, useRef, useMemo, useContext, createContext } = React;

// The dashboard is served by the same server as the API.
const API_BASE = window.location.origin;

// ── API helpers ───────────────────────────────────────────────────────────────
async function apiFetch(path, options = {}) {
  const token = localStorage.getItem('bimbly_token');
  const isFormData = options.body instanceof FormData;
  const res = await fetch(API_BASE + path, {
    ...options,
    headers: {
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
      'Authorization': `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) {
    localStorage.removeItem('bimbly_token');
    window.location.href = API_BASE + '/auth/dashboard/login';
    throw new Error('Your session expired. Please sign in again.');
  }
  return res;
}

// Like apiFetch, but parses JSON and throws a readable error when the request fails.
async function api(path, options = {}) {
  let res;
  try {
    res = await apiFetch(path, options);
  } catch (err) {
    throw new Error(err.message === 'Failed to fetch' ? 'Could not reach Bimbly. Check your connection and try again.' : err.message);
  }
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: res.status, data });
  return data;
}

async function downloadFile(path, filename) {
  const res = await apiFetch(path);
  if (!res.ok) {
    let msg = 'Download failed.';
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── Formatting ────────────────────────────────────────────────────────────────
function localISODate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

function fmtDate(iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
  if (!iso) return '';
  const d = new Date(String(iso).slice(0, 10) + 'T00:00:00');
  if (isNaN(d)) return String(iso);
  return d.toLocaleDateString('en-CA', opts);
}

function fmtDay(iso) {
  if (!iso) return '';
  const today = localISODate();
  const tomorrow = localISODate(addDays(new Date(), 1));
  if (iso === today) return 'Today';
  if (iso === tomorrow) return 'Tomorrow';
  return fmtDate(iso, { weekday: 'short', month: 'short', day: 'numeric' });
}

// "14:30", "14:30:00" -> "2:30 PM". Anything else is shown as-is.
function fmtTime(t) {
  if (!t) return '';
  const m = String(t).match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return String(t);
  let h = parseInt(m[1], 10);
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m[2]} ${ampm}`;
}

function timeToMinutes(t) {
  if (!t) return 9999;
  const s = String(t).trim().toUpperCase();
  const m = s.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return 9999;
  let h = parseInt(m[1], 10);
  if (s.includes('PM') && h < 12) h += 12;
  if (s.includes('AM') && h === 12) h = 0;
  return h * 60 + parseInt(m[2], 10);
}

function fmtServices(v) {
  if (Array.isArray(v)) return v.filter(Boolean).join(', ');
  return v ? String(v) : '';
}

// 210 -> "3 h 30 min" (screen only; never for the voice AI)
function fmtLength(mins) {
  const m = parseInt(mins, 10) || 0;
  const h = Math.floor(m / 60), r = m % 60;
  return [h ? `${h} h` : '', r ? `${r} min` : ''].filter(Boolean).join(' ') || '0 min';
}
const minutesToHHMM = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
// "2:00 PM – 5:30 PM" when the booking has a length, else just the start
function fmtTimeRange(b) {
  const start = timeToMinutes(b.appointment_time);
  const len = parseInt(b.duration_minutes, 10);
  if (start === 9999 || !(len > 0)) return fmtTime(b.appointment_time);
  return `${fmtTime(b.appointment_time)} – ${fmtTime(minutesToHHMM(start + len))}`;
}

function fmtMoney(n, decimals = 0) {
  const num = Number(n || 0);
  return '$' + num.toLocaleString('en-CA', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtPhone(p) {
  if (!p) return '';
  const digits = String(p).replace(/\D/g, '');
  const d = digits.length === 11 && digits[0] === '1' ? digits.slice(1) : digits;
  if (d.length !== 10) return String(p);
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

// Same person, different formats: "+16475551234" == "647 555 1234"
function phoneKey(p) {
  const d = String(p || '').replace(/\D/g, '');
  return d.length === 11 && d[0] === '1' ? d.slice(1) : d;
}

function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
}

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

const PLAN_LABELS = { solo: 'Solo', starter: 'Starter', pro: 'Pro' };

function teamWords(businessType) {
  const t = (businessType || '').toLowerCase();
  if (t.includes('barber')) return { one: 'barber', many: 'barbers', roles: ['Barber', 'Apprentice', 'Manager'] };
  if (t.includes('hair'))   return { one: 'stylist', many: 'stylists', roles: ['Stylist', 'Senior Stylist', 'Creative Director', 'Colorist', 'Apprentice', 'Manager'] };
  if (t.includes('nail'))   return { one: 'technician', many: 'technicians', roles: ['Technician', 'Apprentice', 'Manager'] };
  return { one: 'team member', many: 'team members', roles: ['Team Member', 'Manager'] };
}

// Plans, prices, team limits and "every plan includes": dashboard/plans.js (shared with the competitor monitor)
const { PLAN_ORDER, PLAN_INFO, EVERY_PLAN, teamLimit } = window.BimblyPlans;

function normalizeTeam(list) {
  return (list || []).map(m => typeof m === 'string' ? { name: m, role: '', calendarId: '' } : { role: '', calendarId: '', ...m });
}

// ── Icons ─────────────────────────────────────────────────────────────────────
const ICONS = {
  chevronLeft:  'M15 18l-6-6 6-6',
  chevronDown:  'M6 9l6 6 6-6',
  chevronRight: 'M9 18l6-6-6-6',
  home:     'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  calendar: 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
  users:    'M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 20v-1a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  queue:    'M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01',
  settings: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  card:     'M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM2 10h20M6 15h4',
  sparkle:  'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
  logout:   'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  menu:     'M3 6h18M3 12h18M3 18h18',
  check:    'M20 6 9 17l-5-5',
  x:        'M18 6 6 18M6 6l12 12',
  plus:     'M12 5v14M5 12h14',
  trash:    'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v5M14 11v5',
  copy:     'M9 9h11v11H9zM5 15H4V4h11v1',
  external: 'M14 3h7v7M10 14 21 3M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5',
  download: 'M12 3v12M7 10l5 5 5-5M5 21h14',
  upload:   'M12 21V9M7 14l5-5 5 5M5 3h14',
  search:   'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  phone:    'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z',
  dollar:   'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6',
  clock:    'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
  alert:    'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  info:     'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  back:     'M19 12H5M12 19l-7-7 7-7',
  refresh:  'M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6',
  trend:    'M3 17l6-6 4 4 8-8M14 7h7v7',
  edit:     'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  mail:     'M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM2 6l10 7 10-7',
  bell:     'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0',
  arrow:    'M5 12h14M12 5l7 7-7 7',
};

function Icon({ name, className }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={ICONS[name] || ''} />
    </svg>
  );
}

// ── Toasts ────────────────────────────────────────────────────────────────────
const ToastContext = createContext(() => {});
const useToast = () => useContext(ToastContext);

function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((text, type = 'success') => {
    const id = Date.now() + Math.random();
    setToasts(t => [...t, { id, text, type }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), type === 'error' ? 5000 : 3000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map(t => (
          <div key={t.id} className={`toast toast--${t.type}`}>
            <Icon name={t.type === 'error' ? 'alert' : 'check'} />
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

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

// ── Bookings table (shared by Home, Bookings, Client profile) ────────────────
// ── Shop clock: "has this appointment started?" in the shop's time zone ──────
let SHOP_TZ = null;
let SHOP_DEPOSIT_CENTS = 0; // no-show deposit amount, for the Charge deposit dialog
// A team member signed in (not the owner): Bookings, Walk-ins and Clients only. Set by App.
let VIEWER = { role: 'owner', name: '' };
let SHOP = null; // the signed-in shop (team list for Edit booking)
const isStaff = () => VIEWER.role === 'staff';
function shopNow() {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: SHOP_TZ || undefined, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map(p => [p.type, p.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
  } catch {
    const d = new Date();
    return { date: localISODate(d), minutes: d.getHours() * 60 + d.getMinutes() };
  }
}
function hasStarted(b) {
  const now = shopNow();
  if (!b.appointment_date) return false;
  if (b.appointment_date !== now.date) return b.appointment_date < now.date;
  return timeToMinutes(b.appointment_time) <= now.minutes;
}

// ── Dropdown menu (rendered on top of everything, so tables don't clip it) ───
function ActionMenu({ label, items, busy, buttonLabel = 'Actions' }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  const menu = useRef(null);
  const real = items.filter(it => it !== 'divider');

  const toggle = () => {
    if (open) { setOpen(false); return; }
    const r = btn.current.getBoundingClientRect();
    const height = real.length * 42 + 16;
    const up = r.bottom + height > window.innerHeight - 8 && r.top > height;
    setPos({ top: up ? r.top - height - 4 : r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return undefined;
    const outside = e => { if (!menu.current?.contains(e.target) && !btn.current?.contains(e.target)) setOpen(false); };
    const key = e => { if (e.key === 'Escape' || e.key === 'Tab') { setOpen(false); if (e.key === 'Escape') btn.current?.focus(); } };
    const away = e => { if (!menu.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    const t = setTimeout(() => menu.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true }), 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
    };
  }, [open]);

  const onMenuKey = e => {
    const els = [...menu.current.querySelectorAll('[role="menuitem"]')];
    const i = els.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); els[(i + 1) % els.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); els[(i - 1 + els.length) % els.length].focus(); }
    if (e.key === 'Home') { e.preventDefault(); els[0].focus(); }
    if (e.key === 'End') { e.preventDefault(); els[els.length - 1].focus(); }
  };

  if (!real.length) return null;
  return (
    <>
      <button ref={btn} type="button" className="btn btn--secondary btn--sm menu-btn" aria-haspopup="menu" aria-expanded={open}
        aria-label={label} disabled={busy} onClick={toggle}>
        {busy ? 'Saving…' : buttonLabel}<Icon name="chevronDown" />
      </button>
      {open && pos && ReactDOM.createPortal(
        <div ref={menu} className="menu" role="menu" aria-label={label} style={{ top: pos.top, right: pos.right }} onKeyDown={onMenuKey}>
          {items.map((it, i) => it === 'divider'
            ? <div key={`d${i}`} className="menu-divider" role="separator" />
            : (
              <button key={it.label} type="button" role="menuitem" className={`menu-item ${it.danger ? 'menu-item--danger' : ''}`}
                onClick={() => { setOpen(false); btn.current?.focus({ preventScroll: true }); it.onSelect(); }}>
                {it.icon && <Icon name={it.icon} />}<span>{it.label}</span>
              </button>
            ))}
        </div>,
        document.body
      )}
    </>
  );
}

// What the shop can do with one booking, by where it stands:
//   not started yet      → Cancel
//   started, still open  → Completed · No-show · Cancel
//   completed / no-show  → switch to the other · Undo (back to booked)
//   cancelled            → Restore (if the time is still free)
const isDone = b => ['completed', 'no-show', 'no_show'].includes(String(b.status || '').toLowerCase());
const isNoShow = b => ['no-show', 'no_show'].includes(String(b.status || '').toLowerCase());
const isWalkInRow = b => String(b.id || '').startsWith('walkin-') || String(b.status || '').toLowerCase() === 'walk-in';

function BookingActions({ booking, onChange, onCancelClick, onAssignClick, onEditClick, onMoneyClick }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!booking.appointment_date || isWalkInRow(booking)) return null;
  const who = booking.customer_name || 'Booking';
  const DONE_TEXT = { completed: 'marked completed', 'no-show': 'marked as a no-show. Not counted in revenue', confirmed: isCancelled(booking) ? 'restored' : 'back to booked' };
  const mark = async status => {
    setBusy(true);
    try {
      const d = await api(`/api/bookings/${booking.id}/status`, { method: 'POST', body: JSON.stringify({ status }) });
      onChange(d.booking);
      toast(`${who} ${DONE_TEXT[status]}`);
    } catch (err) { toast(err.message, 'error'); }
    finally { setBusy(false); }
  };
  const cancel = { label: 'Cancel booking…', icon: 'x', danger: true, onSelect: () => onCancelClick(booking) };
  const completed = { label: 'Mark as completed', icon: 'check', onSelect: () => mark('completed') };
  const noShow = { label: 'Mark as no-show', icon: 'alert', onSelect: () => mark('no-show') };
  const undo = { label: 'Undo: back to booked', icon: 'refresh', onSelect: () => mark('confirmed') };

  // Give the booking to someone (or someone else); not on cancelled bookings
  const assign = onAssignClick && {
    label: booking.preferred_barber ? 'Reassign team member…' : 'Assign team member…',
    icon: 'users', onSelect: () => onAssignClick(booking),
  };

  let items;
  if (isCancelled(booking)) items = [{ label: 'Restore booking', icon: 'refresh', onSelect: () => mark('confirmed') }];
  else if (isDone(booking)) items = [isNoShow(booking) ? { ...completed, label: 'Change to completed' } : { ...noShow, label: 'Change to no-show' }, undo];
  else if (hasStarted(booking)) items = [completed, noShow, 'divider', cancel];
  else items = [cancel];
  if (assign && !isCancelled(booking)) items = [assign, items[0] === cancel ? 'divider' : null, ...items].filter(Boolean);
  // Change time, length, services (not on cancelled bookings)
  if (onEditClick && !isCancelled(booking)) items = [{ label: 'Edit time, length or services…', icon: 'edit', onSelect: () => onEditClick(booking) }, ...items];
  // Money (owner only): refund an online payment, charge or waive the no-show deposit
  if (onMoneyClick) {
    const money = [];
    if (booking.payment_status === 'paid') money.push({ label: 'Refund payment…', icon: 'refresh', onSelect: () => onMoneyClick('refund', booking) });
    if (booking.deposit_status === 'secured') {
      money.push({ label: 'Charge no-show deposit…', icon: 'alert', danger: true, onSelect: () => onMoneyClick('no-show', booking) });
      money.push({ label: 'Waive deposit', icon: 'x', onSelect: () => onMoneyClick('waive', booking) });
    }
    if (money.length) items = [...items, 'divider', ...money];
  }

  return <ActionMenu label={`Actions for ${who}, ${fmtDay(booking.appointment_date)} ${fmtTime(booking.appointment_time)}`} items={items} busy={busy} />;
}

// Assign or reassign a booking's team member. Lists the team with who's free and
// who does the service; picking someone busy or not qualified asks to confirm.
function AssignMemberDialog({ booking, onClose, onAssigned }) {
  const toast = useToast();
  const [members, setMembers] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState(''); // server said busy / not qualified: confirm to go ahead

  useEffect(() => {
    api(`/api/bookings/${booking.id}/assign-options`)
      .then(d => {
        setMembers(d.members || []);
        const first = (d.members || []).find(m => !m.current && m.canDo && !m.conflict);
        if (first) setPick(first.name);
      })
      .catch(err => setLoadError(err.message));
  }, [booking.id]);

  const chosen = (members || []).find(m => m.name === pick);
  const needsForce = !!warning || (chosen && (!chosen.canDo || chosen.conflict));

  const save = async () => {
    if (!pick) return;
    setBusy(true);
    try {
      const d = await api(`/api/bookings/${booking.id}/assign`, { method: 'POST', body: JSON.stringify({ teamMember: pick, force: needsForce }) });
      onAssigned(d.booking);
      toast(`${booking.customer_name || 'Booking'} is now with ${d.booking.preferred_barber}`);
      onClose();
    } catch (err) {
      if (err.status === 409) setWarning(err.message); else toast(err.message, 'error');
      setBusy(false);
    }
  };

  const status = m => {
    if (m.current) return { text: 'Has this booking now', cls: 'badge--blue' };
    if (!m.canDo) return { text: "Doesn't do this service", cls: 'badge--amber' };
    if (m.conflict) return { text: 'Busy', cls: 'badge--amber' };
    return { text: 'Free', cls: 'badge--green' };
  };

  const title = booking.preferred_barber ? 'Reassign team member' : 'Assign team member';
  return (
    <Modal title={title} onClose={onClose} actions={<>
      <button className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn--primary" onClick={save} disabled={busy || !pick || !members || chosen?.current}>
        {busy ? 'Saving…' : needsForce ? 'Assign anyway' : 'Assign'}
      </button>
    </>}>
      <p>
        <strong>{booking.customer_name || 'This customer'}</strong>, {fmtServices(booking.service_ids) || 'appointment'} on {fmtDate(booking.appointment_date, { weekday: 'long', month: 'long', day: 'numeric' })} at {fmtTime(booking.appointment_time)}.
        {' '}{booking.preferred_barber ? <>Now with <strong>{booking.preferred_barber}</strong>.</> : 'No team member chosen yet.'}
      </p>
      {loadError && <div className="notice notice--error" role="alert">{loadError}</div>}
      {!members && !loadError && <p className="assign-loading">Checking who's free…</p>}
      {members && !members.length && <div className="notice">Add team members in Settings → Team first.</div>}
      {members && members.length > 0 && (
        <div className="assign-list" role="radiogroup" aria-label="Team member">
          {members.map(m => {
            const st = status(m);
            return (
              <label key={m.name} className={`assign-option ${pick === m.name ? 'is-picked' : ''} ${m.current ? 'is-current' : ''}`}>
                <input type="radio" name="assign-member" value={m.name} checked={pick === m.name} disabled={m.current || busy}
                  onChange={() => { setPick(m.name); setWarning(''); }} />
                <span className="assign-who">
                  <span className="assign-name">{m.name}</span>
                  {(m.role || m.conflictShort) && <span className="assign-sub">{[m.role, m.conflict ? m.conflictShort : ''].filter(Boolean).join(' · ')}</span>}
                </span>
                <span className={`badge ${st.cls}`}>{st.text}</span>
              </label>
            );
          })}
        </div>
      )}
      {(warning || (chosen && !chosen.current && (!chosen.canDo || chosen.conflict))) && (
        <div className="notice notice--warn" role="status">
          {warning || (!chosen.canDo ? `${chosen.name} doesn't do this service.` : chosen.conflictText)} You can still assign it.
        </div>
      )}
    </Modal>
  );
}

// "Cancel this booking?" with the option to text the customer
function CancelBookingDialog({ booking, onClose, onCancelled }) {
  const toast = useToast();
  const hasPhone = !!booking.customer_phone;
  const [textCustomer, setTextCustomer] = useState(hasPhone);
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      const d = await api(`/api/bookings/${booking.id}/cancel`, { method: 'POST', body: JSON.stringify({ textCustomer: hasPhone && textCustomer }) });
      onCancelled(d.booking);
      toast(textCustomer && hasPhone ? (d.texted ? 'Booking cancelled and customer texted' : "Booking cancelled. The text didn't send") : 'Booking cancelled', textCustomer && hasPhone && !d.texted ? 'error' : undefined);
      onClose();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog title="Cancel this booking?" confirmLabel="Cancel booking" cancelLabel="Keep booking" busy={busy} onCancel={onClose} onConfirm={confirm}>
      <p>
        <strong>{booking.customer_name || 'This customer'}</strong>, {fmtServices(booking.service_ids) || 'appointment'} on {fmtDate(booking.appointment_date, { weekday: 'long', month: 'long', day: 'numeric' })} at {fmtTime(booking.appointment_time)}
        {booking.preferred_barber ? ` with ${booking.preferred_barber}` : ''}. The time opens up for other bookings. This can't be undone.
      </p>
      <SwitchRow id="cancel-text" title="Text the customer that it's cancelled"
        description={hasPhone ? `Sent to ${fmtPhone(booking.customer_phone)} from your Bimbly number.` : 'No phone number on this booking.'}
        checked={hasPhone && textCustomer} disabled={!hasPhone || busy} onChange={setTextCustomer} />
    </ConfirmDialog>
  );
}

// Edit a booking after talking to the customer: move it, make it longer, add a
// service, change the team member or the note. A clash with another booking,
// blocked time or opening hours shows a warning and "Save anyway": the shop may
// overlap bookings on purpose (the AI never books into them).
function EditBookingDialog({ booking, business = SHOP, onClose, onSaved }) {
  const toast = useToast();
  const members = normalizeTeam(business?.team_members || business?.barbers).map(m => m.name).filter(Boolean);
  const initialServices = (Array.isArray(booking.service_ids) ? booking.service_ids : [booking.service_ids])
    .flatMap(x => String(x || '').split(/\s+\+\s+/)).map(x => x.trim()).filter(Boolean);
  const [menu, setMenu] = useState(null);
  const [form, setForm] = useState({
    services: initialServices,
    date: booking.appointment_date,
    time: String(booking.appointment_time || '').slice(0, 5),
    duration: parseInt(booking.duration_minutes, 10) > 0 ? parseInt(booking.duration_minutes, 10) : null, // null until the menu loads
    teamMember: booking.preferred_barber || '',
    notes: bookingNote(booking),
  });
  const [textTouched, setTextTouched] = useState(false);
  const [textCustomer, setTextCustomer] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState(''); // 409 from the server: confirm to save anyway

  const lengthOf = name => {
    const hit = (menu || []).find(x => String(x.name).toLowerCase() === String(name).toLowerCase());
    return parseInt(hit?.duration_minutes, 10) || 0;
  };

  useEffect(() => {
    api('/api/services')
      .then(d => {
        const list = d.services || [];
        setMenu(list);
        // No saved length: start from the services' total (or an hour)
        setForm(f => {
          if (f.duration) return f;
          const total = f.services.reduce((sum, n) => sum + (parseInt(list.find(x => String(x.name).toLowerCase() === n.toLowerCase())?.duration_minutes, 10) || 0), 0);
          return { ...f, duration: total || 60 };
        });
      })
      .catch(() => { setMenu([]); setForm(f => (f.duration ? f : { ...f, duration: 60 })); });
  }, []);

  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setWarning(''); setError(''); };
  // Adding a service adds its length, removing one takes it off (the shop can still type any length)
  const addService = name => {
    if (!name || form.services.some(x => x.toLowerCase() === name.toLowerCase())) return;
    setForm(f => ({ ...f, services: [...f.services, name], duration: (f.duration || 0) + lengthOf(name) }));
    setWarning('');
  };
  const removeService = name => {
    setForm(f => ({ ...f, services: f.services.filter(x => x !== name), duration: Math.max(5, (f.duration || 0) - lengthOf(name)) }));
    setWarning('');
  };

  const hours = Math.floor((form.duration || 0) / 60);
  const mins = (form.duration || 0) % 60;
  const setLength = (h, m) => set('duration', Math.max(5, h * 60 + m));
  const servicesTotal = form.services.reduce((sum, n) => sum + lengthOf(n), 0);

  const timeChanged = form.date !== booking.appointment_date || form.time !== String(booking.appointment_time || '').slice(0, 5);
  const hasPhone = !!booking.customer_phone;
  const sendText = hasPhone && (textTouched ? textCustomer : timeChanged); // on by default once the time moves
  const startMin = timeToMinutes(form.time);
  const endsAt = startMin !== 9999 && form.duration ? fmtTime(minutesToHHMM(startMin + form.duration)) : '';
  const nothingChanged = !timeChanged
    && form.duration === parseInt(booking.duration_minutes, 10)
    && form.teamMember === (booking.preferred_barber || '')
    && form.notes === bookingNote(booking)
    && form.services.join('|') === initialServices.join('|');

  const save = async () => {
    setError('');
    if (!form.services.length) { setError('Pick at least one service.'); return; }
    if (!form.date || !form.time) { setError('Pick a date and time.'); return; }
    setSaving(true);
    try {
      const d = await api(`/api/bookings/${booking.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          services: form.services, date: form.date, time: form.time, durationMinutes: form.duration,
          teamMember: form.teamMember, notes: form.notes, textCustomer: sendText, force: !!warning,
        }),
      });
      onSaved(d.booking);
      const who = booking.customer_name || 'Booking';
      if (sendText) toast(d.texted ? `${who} updated and texted the new details` : `${who} updated. The text didn't send`, d.texted ? undefined : 'error');
      else toast(`${who} updated`);
      onClose();
    } catch (err) {
      if (err.status === 409) setWarning(err.message); else setError(err.message);
      setSaving(false);
    }
  };

  const addable = (menu || []).filter(x => !form.services.some(n => n.toLowerCase() === String(x.name).toLowerCase()));

  return (
    <Modal title="Edit booking" onClose={onClose} actions={<>
      <button className="btn btn--secondary" onClick={onClose} disabled={saving}>Cancel</button>
      <button className="btn btn--primary" form="edit-booking-form" type="submit" disabled={saving || !form.duration || nothingChanged}>
        {saving ? 'Saving…' : warning ? 'Save anyway' : 'Save changes'}
      </button>
    </>}>
      <p><strong>{booking.customer_name || 'This customer'}</strong>{booking.customer_phone ? ` · ${fmtPhone(booking.customer_phone)}` : ''}</p>
      <form id="edit-booking-form" className="stack" style={{ gap: 16 }} onSubmit={e => { e.preventDefault(); save(); }}>
        <div className="form-grid">
          <Field label="Services" className="span-2">
            <div className="chips">
              {form.services.map(n => (
                <span key={n} className="chip">
                  {n}
                  <button type="button" className="chip-remove" aria-label={`Remove ${n}`} disabled={saving || form.services.length === 1} onClick={() => removeService(n)}>
                    <Icon name="x" />
                  </button>
                </span>
              ))}
            </div>
            {addable.length > 0 && (
              <select className="select" aria-label="Add a service" value="" disabled={saving} onChange={e => addService(e.target.value)} style={{ marginTop: 8 }}>
                <option value="">+ Add a service…</option>
                {addable.map(x => <option key={x.id || x.name} value={x.name}>{x.name}{x.duration_minutes ? ` · ${fmtLength(x.duration_minutes)}` : ''}</option>)}
              </select>
            )}
          </Field>
          <Field label="Date" htmlFor="eb-date">
            <input id="eb-date" className="input" type="date" required value={form.date} onChange={e => set('date', e.target.value)} />
          </Field>
          <Field label="Start time" htmlFor="eb-time">
            <input id="eb-time" className="input" type="time" step="300" required value={form.time} onChange={e => set('time', e.target.value)} />
          </Field>
          <Field label="Length" htmlFor="eb-hours" className="span-2"
            hint={form.duration ? <>Ends at {endsAt}.{servicesTotal > 0 && servicesTotal !== form.duration && <> The services add up to {fmtLength(servicesTotal)}. <button type="button" className="link-name" onClick={() => set('duration', servicesTotal)}>Use that</button></>}</> : 'Loading…'}>
            <div className="row" style={{ gap: 8 }}>
              <div className="input-group input-group--suffix">
                <select id="eb-hours" className="select" aria-label="Hours" value={hours} disabled={!form.duration} onChange={e => setLength(parseInt(e.target.value, 10), mins)}>
                  {Array.from({ length: 13 }, (_, h) => <option key={h} value={h}>{h}</option>)}
                </select>
                <span className="input-addon">h</span>
              </div>
              <div className="input-group input-group--suffix">
                <select className="select" aria-label="Minutes" value={mins - (mins % 5)} disabled={!form.duration} onChange={e => setLength(hours, parseInt(e.target.value, 10))}>
                  {Array.from({ length: 12 }, (_, i) => i * 5).map(m => <option key={m} value={m}>{String(m).padStart(2, '0')}</option>)}
                </select>
                <span className="input-addon">min</span>
              </div>
            </div>
          </Field>
          {members.length > 1 && (
            <Field label="With" htmlFor="eb-member" className="span-2">
              <select id="eb-member" className="select" value={form.teamMember} onChange={e => set('teamMember', e.target.value)}>
                <option value="">Anyone</option>
                {members.map(m => <option key={m} value={m}>{m}</option>)}
                {form.teamMember && !members.includes(form.teamMember) && <option value={form.teamMember}>{form.teamMember}</option>}
              </select>
            </Field>
          )}
          <Field label="Notes" optional htmlFor="eb-notes" className="span-2">
            <input id="eb-notes" className="input" maxLength={500} value={form.notes} onChange={e => set('notes', e.target.value)} />
          </Field>
        </div>
        <SwitchRow id="eb-text" title="Text the customer the new details"
          description={hasPhone ? `Sent to ${fmtPhone(booking.customer_phone)} from your Bimbly number.` : 'No phone number on this booking.'}
          checked={sendText} disabled={!hasPhone || saving} onChange={v => { setTextTouched(true); setTextCustomer(v); }} />
        {warning && <Notice type="warn">{warning} You can still save it. The AI receptionist won't book anyone into overlapping time.</Notice>}
        {error && <Notice type="error">{error}</Notice>}
      </form>
    </Modal>
  );
}

// Notes worth showing ("none" is what the AI writes when there are none)
const bookingNote = b => { const n = String(b.special_requests || '').trim(); return n && !/^(none|no|n\/a|-)$/i.test(n) ? n : ''; };

function BookingsTable({ bookings, showCustomer = true, compact = false, onClientClick, onDepositAction, onBookingChange, emptyTitle = 'No bookings yet', emptySub = 'Your AI receptionist is ready to take calls.' }) {
  const [onMoneyClick, moneyDialogs] = useMoneyDialogs(onDepositAction);
  const [toCancel, setToCancel] = useState(null);
  const [toAssign, setToAssign] = useState(null);
  const [toEdit, setToEdit] = useState(null);

  if (!bookings.length) return <EmptyState icon="phone" title={emptyTitle} sub={emptySub} />;
  const showActions = !!onBookingChange && bookings.some(b => !isWalkInRow(b));

  const hasMoney = b => (b.deposit_status && b.deposit_status !== 'none') || (b.payment_status && b.payment_status !== 'none');
  const showDeposits = !compact && bookings.some(hasMoney);

  return (
    <div className="table-wrap table-wrap--bookings">
      <table className="data-table">
        <thead>
          <tr>
            <th>Appointment</th>
            {showCustomer && <th>Customer</th>}
            <th>Service</th>
            <th>Team member</th>
            <th>Status</th>
            {showDeposits && <th className="col-actions">Payment</th>}
            {showActions && <th className="col-actions"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {bookings.map(b => (
            <tr key={b.id} className={isCancelled(b) ? 'is-cancelled' : ''}>
              <td className="nowrap">
                <div className="cell-name">{fmtDay(b.appointment_date) || '-'}</div>
                <div className="cell-sub num">{fmtTimeRange(b)}</div>
              </td>
              {showCustomer && (
                <td className="nowrap">
                  {onClientClick && b.customer_phone ? (
                    <button className="link-name" onClick={() => onClientClick(b)}>{b.customer_name || 'Unknown caller'}</button>
                  ) : (
                    <div className="cell-name">{b.customer_name || 'Unknown caller'}</div>
                  )}
                  {b.customer_phone && <div className="cell-sub num">{fmtPhone(b.customer_phone)}</div>}
                </td>
              )}
              <td className="col-service">
                <div>{fmtServices(b.service_ids) || <span className="muted">-</span>}</div>
                {!compact && bookingNote(b) && <div className="cell-sub cell-clip" title={bookingNote(b)}>Note: {bookingNote(b)}</div>}
              </td>
              <td>{b.preferred_barber || <span className="muted">Anyone</span>}</td>
              <td>
                <div className="status-stack">
                  <StatusBadge status={b.status} />
                  <span className="status-by" title={bookedByLabel(b).title}>{bookedByLabel(b).text}</span>
                </div>
              </td>
              {showDeposits && (
                <td className="col-actions">
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <PaymentBadge booking={b} />
                    {b.payment_status === 'paid' && onDepositAction && (
                      <button className="btn btn--secondary btn--sm" onClick={() => onMoneyClick('refund', b)}>Refund</button>
                    )}
                    <DepositBadge status={b.deposit_status} />
                    {b.deposit_status === 'secured' && onDepositAction && (
                      <>
                        <button className="btn btn--danger-outline btn--sm" onClick={() => onMoneyClick('no-show', b)}>Charge deposit</button>
                        <button className="btn btn--secondary btn--sm" onClick={() => onDepositAction(b.id, 'waive')}>Waive</button>
                      </>
                    )}
                  </div>
                </td>
              )}
              {showActions && (
                <td className="col-actions">
                  <BookingActions booking={b} onChange={onBookingChange} onCancelClick={setToCancel} onAssignClick={setToAssign} onEditClick={setToEdit} onMoneyClick={onMoneyClick} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {/* Phones: the same bookings as cards (the table is hidden there) */}
      <ul className="booking-cards">
        {bookings.map(b => (
          <li key={b.id} className={`booking-card ${isCancelled(b) ? 'is-cancelled' : ''}`}>
            <div className="booking-card-top">
              <span className="booking-card-when">{fmtDay(b.appointment_date)} · {fmtTimeRange(b)}</span>
              <StatusBadge status={b.status} />
            </div>
            {showCustomer && (
              onClientClick && b.customer_phone
                ? <button className="link-name booking-card-name" onClick={() => onClientClick(b)}>{b.customer_name || 'Unknown caller'}</button>
                : <div className="cell-name booking-card-name">{b.customer_name || 'Unknown caller'}</div>
            )}
            <div className="booking-card-meta">{[fmtServices(b.service_ids), b.preferred_barber ? `with ${b.preferred_barber}` : 'Anyone'].filter(Boolean).join(' · ')}</div>
            {bookingNote(b) && <div className="booking-card-meta">Note: {bookingNote(b)}</div>}
            <div className="booking-card-foot">
              <BookedBy booking={b} />
              {showDeposits && <PaymentBadge booking={b} />}
              {showDeposits && <DepositBadge status={b.deposit_status} />}
              {showActions && <span className="booking-card-actions"><BookingActions booking={b} onChange={onBookingChange} onCancelClick={setToCancel} onAssignClick={setToAssign} onEditClick={setToEdit} onMoneyClick={onMoneyClick} /></span>}
            </div>
          </li>
        ))}
      </ul>
      {toCancel && <CancelBookingDialog booking={toCancel} onClose={() => setToCancel(null)} onCancelled={onBookingChange} />}
      {toAssign && <AssignMemberDialog booking={toAssign} onClose={() => setToAssign(null)} onAssigned={onBookingChange} />}
      {toEdit && <EditBookingDialog booking={toEdit} onClose={() => setToEdit(null)} onSaved={onBookingChange} />}
      {moneyDialogs}
    </div>
  );
}

// Refund / charge-deposit confirmations, shared by the list and the by-team view.
// Returns [onMoneyClick, dialogs]; waive needs no confirmation.
function useMoneyDialogs(onDepositAction) {
  const [toRefund, setToRefund] = useState(null);
  const [noShow, setNoShow] = useState(null);
  const [busy, setBusy] = useState(false);
  const onMoneyClick = !onDepositAction ? undefined : (action, b) => {
    if (action === 'refund') setToRefund(b);
    else if (action === 'no-show') setNoShow(b);
    else onDepositAction(b.id, 'waive');
  };
  const run = async (b, action, close) => { setBusy(true); await onDepositAction(b.id, action); setBusy(false); close(null); };
  const dialogs = (
    <>
      {toRefund && (
        <ConfirmDialog
          title="Refund this payment?"
          confirmLabel={`Refund ${toRefund.payment_amount ? fmtMoney(toRefund.payment_amount / 100, 2) : 'payment'}`}
          busy={busy}
          onCancel={() => setToRefund(null)}
          onConfirm={() => run(toRefund, 'refund', setToRefund)}
        >
          {toRefund.customer_name || 'The customer'} gets the full amount back on their card in 5 to 10 business days. Stripe keeps its processing fee. The booking itself isn't cancelled.
        </ConfirmDialog>
      )}
      {noShow && (
        <ConfirmDialog
          title="Charge the no-show deposit?"
          confirmLabel={`Charge ${SHOP_DEPOSIT_CENTS ? fmtMoney(SHOP_DEPOSIT_CENTS / 100, 2) : 'deposit'}`}
          busy={busy}
          onCancel={() => setNoShow(null)}
          onConfirm={() => run(noShow, 'no-show', setNoShow)}
        >
          {noShow.customer_name || 'This customer'} will be charged their deposit for missing the appointment on {fmtDate(noShow.appointment_date)}, and the booking is marked as a no-show. This can't be undone.
        </ConfirmDialog>
      )}
    </>
  );
  return [onMoneyClick, dialogs];
}

// How a booking was made: by Bimbly (phone call or online booking page),
// by a team member from the dashboard (shows their name), or a walk-in.
function bookedByLabel(b) {
  const source = String(b.source || 'voice').toLowerCase();
  if (source === 'manual') return { text: b.booked_by || 'Team member', tone: '', title: b.booked_by ? `Added by ${b.booked_by}` : 'Added from the dashboard' };
  if (source === 'walk_in') return { text: 'Walk-in', tone: 'amber', title: 'Checked in as a walk-in' };
  if (source === 'online') return { text: 'Bimbly · online', tone: 'blue', title: 'Booked on your Bimbly booking page' };
  return { text: 'Bimbly · call', tone: 'blue', title: 'Booked by Bimbly on a phone call' };
}

function BookedBy({ booking }) {
  const l = bookedByLabel(booking);
  return <span className={`badge ${l.tone ? 'badge--' + l.tone : 'badge--outline'}`} title={l.title}>{l.text}</span>;
}

function nextQuarterHour() {
  const d = new Date();
  const m = Math.ceil((d.getHours() * 60 + d.getMinutes() + 1) / 15) * 15;
  if (m >= 24 * 60) return '09:00';
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// Owner or a team member adds a booking by hand (phone-in at the desk, regulars, etc.)
// Clients whose name or phone matches what's typed (name: any word starts with it, or contains it; phone: digits)
function matchClients(clients, field, value, limit = 6) {
  if (!clients || !clients.length) return [];
  if (field === 'phone') {
    const digits = phoneKey(value);
    if (digits.length < 3) return [];
    return clients.filter(c => phoneKey(c.phone).includes(digits)).slice(0, limit);
  }
  const q = String(value || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const starts = [], contains = [];
  for (const c of clients) {
    const n = String(c.name || '').toLowerCase();
    if (n.split(/\s+/).some(w => w.startsWith(q)) || n.startsWith(q)) starts.push(c);
    else if (n.includes(q)) contains.push(c);
  }
  return [...starts, ...contains].slice(0, limit);
}

function clientSummary(c) {
  const visits = Number(c.visit_count) || 0;
  return [
    visits ? `${visits} visit${visits === 1 ? '' : 's'}` : 'No visits yet',
    c.last_visit ? `last ${fmtDate(c.last_visit, { month: 'short', day: 'numeric', year: 'numeric' })}` : '',
  ].filter(Boolean).join(' · ');
}

function AddBookingDialog({ business, onClose, onSaved }) {
  const toast = useToast();
  const members = normalizeTeam(business?.team_members || business?.barbers).map(m => m.name).filter(Boolean);
  const bookers = isStaff() ? [VIEWER.name] : [...new Set([...members, business?.owner_name].filter(Boolean))];
  const [services, setServices] = useState(null);
  const [clients, setClients] = useState(null);
  const [form, setForm] = useState({
    customerName: '', customerPhone: '', customerEmail: '',
    service: '', date: localISODate(), time: nextQuarterHour(),
    teamMember: '', notes: '', bookedBy: bookers[0] || '', textCustomer: true,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(null); // 409 from saving: { error, alternatives }
  const [check, setCheck] = useState(null);       // live check: { available, error, alternatives, members, duration }
  const [checking, setChecking] = useState(false);
  const [picked, setPicked] = useState(null);     // client chosen from the list
  const [suggestFor, setSuggestFor] = useState(null); // 'name' | 'phone' while typing in one of them
  const [hi, setHi] = useState(0);
  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setConflict(null); };

  useEffect(() => {
    api('/api/services')
      .then(d => {
        const list = d.services || [];
        setServices(list);
        if (list.length) setForm(f => (f.service ? f : { ...f, service: list[0].name }));
      })
      .catch(() => setServices([]));
    api('/api/clients').then(d => setClients(d.clients || [])).catch(() => setClients([]));
  }, []);

  // Is the time free, and who on the team is? Asked as the shop changes the details.
  useEffect(() => {
    if (!form.service || !/^\d{2}:\d{2}$/.test(form.time) || !/^\d{4}-\d{2}-\d{2}$/.test(form.date)) { setCheck(null); return; }
    let stale = false;
    setChecking(true);
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ date: form.date, time: form.time, service: form.service, teamMember: form.teamMember });
      api(`/api/bookings/check?${qs}`)
        .then(d => { if (!stale) setCheck(d); })
        .catch(() => { if (!stale) setCheck(null); }) // the save still checks
        .finally(() => { if (!stale) setChecking(false); });
    }, 300);
    return () => { stale = true; clearTimeout(t); };
  }, [form.date, form.time, form.service, form.teamMember]);

  const pickClient = c => {
    setPicked(c);
    setSuggestFor(null);
    setConflict(null);
    setForm(f => ({
      ...f,
      customerName: c.name || f.customerName,
      customerPhone: c.phone ? fmtPhone(c.phone) : f.customerPhone,
      service: c.preferred_service && (services || []).some(s => s.name === c.preferred_service) ? c.preferred_service : f.service,
      teamMember: c.preferred_barber && members.includes(c.preferred_barber) ? c.preferred_barber : f.teamMember,
    }));
  };
  // Typing over a picked client's name or phone means it's someone else
  const typeContact = (k, v) => {
    set(k, v);
    setSuggestFor(k === 'customerName' ? 'name' : 'phone');
    setHi(0);
    if (picked) setPicked(null);
  };

  const suggestions = suggestFor && !picked
    ? matchClients(clients, suggestFor, suggestFor === 'name' ? form.customerName : form.customerPhone)
    : [];
  // A full phone number already on file, though nobody was picked
  const phoneMatches = !picked && phoneKey(form.customerPhone).length >= 10
    ? (clients || []).filter(c => phoneKey(c.phone) === phoneKey(form.customerPhone))
    : [];

  const onContactKey = e => {
    if (!suggestions.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(i => (i + 1) % suggestions.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(i => (i - 1 + suggestions.length) % suggestions.length); }
    else if (e.key === 'Enter') { e.preventDefault(); pickClient(suggestions[Math.min(hi, suggestions.length - 1)]); }
    else if (e.key === 'Escape') { e.stopPropagation(); setSuggestFor(null); }
  };

  const warning = conflict || (check && !check.available ? check : null);
  const needsForce = !!warning;

  const save = async (force = false) => {
    setError('');
    if (!form.customerName.trim()) { setError('Enter the customer’s name.'); return; }
    if (!form.service.trim()) { setError('Pick a service.'); return; }
    if (!form.bookedBy) { setError('Pick who is adding this booking.'); return; }
    setSaving(true);
    try {
      const res = await apiFetch('/api/bookings', { method: 'POST', body: JSON.stringify({ ...form, force }) });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) { setConflict(data); setSaving(false); return; }
      if (!res.ok) throw new Error(data.error || 'Couldn’t save the booking.');
      toast('Booking added');
      onSaved(data.booking);
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  const hasPhone = form.customerPhone.trim().length > 0;
  const memberInfo = name => (check?.members || []).find(m => m.name === name);
  const memberLabel = name => {
    const m = memberInfo(name);
    if (!m) return name;
    if (!m.canDo) return `${name} · doesn’t do this`;
    if (m.conflict) return `${name} · busy`;
    return `${name} · free`;
  };
  // Free instead, when the chosen member can't
  const freeOthers = form.teamMember && warning
    ? (check?.members || []).filter(m => m.canDo && !m.conflict && m.name !== form.teamMember).map(m => m.name)
    : [];

  const suggestList = list => (
    <ul className="client-suggest" role="listbox" aria-label="Matching clients">
      {list.map((c, i) => (
        <li key={c.id} role="option" aria-selected={i === hi}>
          <button type="button" className={`client-suggest-item${i === hi ? ' is-active' : ''}`}
            onMouseDown={e => e.preventDefault()} onClick={() => pickClient(c)} onMouseEnter={() => setHi(i)}>
            <span className="client-suggest-name">{c.name}</span>
            <span className="client-suggest-meta">{fmtPhone(c.phone)} · {clientSummary(c)}</span>
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <Modal title="Add a booking" onClose={onClose} actions={<>
      <button className="btn btn--secondary" onClick={onClose} disabled={saving}>Cancel</button>
      {needsForce
        ? <button className="btn btn--primary" onClick={() => save(true)} disabled={saving}>{saving ? 'Saving…' : 'Book anyway'}</button>
        : <button className="btn btn--primary" form="add-booking-form" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add booking'}</button>}
    </>}>
      <form id="add-booking-form" className="stack" style={{ gap: 16 }} onSubmit={e => { e.preventDefault(); save(false); }}>
        <div className="form-grid">
          <Field label="Customer name" htmlFor="ab-name" className="span-2"
            hint={!picked && clients && clients.length ? 'Start typing to find someone on your client list.' : null}>
            <input id="ab-name" className="input" maxLength={100} required autoFocus autoComplete="off"
              role="combobox" aria-expanded={suggestFor === 'name' && suggestions.length > 0} aria-autocomplete="list"
              value={form.customerName} onChange={e => typeContact('customerName', e.target.value)}
              onKeyDown={onContactKey} onBlur={() => setSuggestFor(null)} />
            {suggestFor === 'name' && suggestions.length > 0 && suggestList(suggestions)}
          </Field>
          <Field label="Phone" optional htmlFor="ab-phone">
            <input id="ab-phone" className="input" type="tel" inputMode="tel" autoComplete="off"
              role="combobox" aria-expanded={suggestFor === 'phone' && suggestions.length > 0} aria-autocomplete="list"
              value={form.customerPhone} onChange={e => typeContact('customerPhone', e.target.value)}
              onKeyDown={onContactKey} onBlur={() => setSuggestFor(null)} />
          </Field>
          <Field label="Email" optional htmlFor="ab-email">
            <input id="ab-email" className="input" type="email" value={form.customerEmail} onChange={e => set('customerEmail', e.target.value)} />
          </Field>
          {suggestFor === 'phone' && suggestions.length > 0 && <div className="span-2">{suggestList(suggestions)}</div>}
          {picked && (
            <div className="span-2 client-picked">
              <span className="badge badge--green">Returning client</span>
              <span>
                <strong>{picked.name}</strong> · {clientSummary(picked)}
                {(picked.preferred_service || picked.preferred_barber) && <> · usually {[picked.preferred_service, picked.preferred_barber && `with ${picked.preferred_barber}`].filter(Boolean).join(' ')}</>}
              </span>
              <button type="button" className="link-name" onClick={() => { setPicked(null); setForm(f => ({ ...f, customerName: '', customerPhone: '' })); }}>Not them?</button>
            </div>
          )}
          {!picked && phoneMatches.length > 0 && (
            <div className="span-2 client-picked">
              <span className="badge">On file</span>
              <span>This number belongs to {phoneMatches.map((c, i) => (
                <React.Fragment key={c.id}>
                  {i > 0 && (i === phoneMatches.length - 1 ? ' and ' : ', ')}
                  <button type="button" className="link-name" onClick={() => pickClient(c)}>{c.name}</button>
                </React.Fragment>
              ))}. {phoneMatches.length === 1 ? 'Pick them to use their details, or keep going for someone new on the same phone.' : 'Pick one, or keep going for someone new.'}</span>
            </div>
          )}
          <Field label="Service" htmlFor="ab-service" className="span-2">
            {services && services.length ? (
              <select id="ab-service" className="select" value={form.service} onChange={e => set('service', e.target.value)}>
                {services.map(s => <option key={s.id || s.name} value={s.name}>{s.name}{s.price != null ? ` · ${fmtMoney(s.price)}` : ''}</option>)}
              </select>
            ) : (
              <input id="ab-service" className="input" maxLength={100} required placeholder={services ? 'e.g. Haircut' : 'Loading…'} value={form.service} onChange={e => set('service', e.target.value)} />
            )}
          </Field>
          <Field label="Date" htmlFor="ab-date">
            <input id="ab-date" className="input" type="date" required value={form.date} onChange={e => set('date', e.target.value)} />
          </Field>
          <Field label="Time" htmlFor="ab-time">
            <input id="ab-time" className="input" type="time" step="900" required value={form.time} onChange={e => set('time', e.target.value)} />
          </Field>
          {members.length > 1 && (
            <Field label="With" htmlFor="ab-member">
              <select id="ab-member" className="select" value={form.teamMember} onChange={e => set('teamMember', e.target.value)}>
                <option value="">Anyone</option>
                {members.map(m => <option key={m} value={m}>{memberLabel(m)}</option>)}
              </select>
            </Field>
          )}
          {!isStaff() && (
            <Field label="Added by" htmlFor="ab-by" className={members.length > 1 ? '' : 'span-2'}>
              <select id="ab-by" className="select" value={form.bookedBy} onChange={e => set('bookedBy', e.target.value)}>
                {bookers.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </Field>
          )}
          {((checking && !check) || (check && check.available && !conflict)) && <div className="span-2 slot-status" aria-live="polite">
            {checking && !check && <span className="muted">Checking the time…</span>}
            {check && check.available && !conflict && (
              <span className="slot-status-free"><Icon name="check" />
                {form.teamMember ? `${form.teamMember} is free` : 'This time is free'}, {fmtTime(form.time)} – {fmtTime(minutesToHHMM(timeToMinutes(form.time) + (check.duration || 60)))}.
              </span>
            )}
          </div>}
          <Field label="Notes" optional htmlFor="ab-notes" className="span-2">
            <input id="ab-notes" className="input" maxLength={500} value={form.notes} onChange={e => set('notes', e.target.value)} />
          </Field>
        </div>
        <SwitchRow id="ab-text" title="Text the customer a confirmation"
          description={hasPhone ? 'Sent from your Bimbly number.' : 'Add a phone number to send one.'}
          checked={hasPhone && form.textCustomer} disabled={!hasPhone} onChange={v => set('textCustomer', v)} />
        {warning && (
          <Notice type="warn">
            {warning.error}
            {freeOthers.length > 0 && <> Free then instead: {freeOthers.map((n, i) => (
              <React.Fragment key={n}>
                {i > 0 && ', '}
                <button type="button" className="link-name" onClick={() => set('teamMember', n)}>{n}</button>
              </React.Fragment>
            ))}.</>}
            {warning.alternatives && warning.alternatives.length > 0 && <> Free nearby: {warning.alternatives.map((a, i) => (
              <React.Fragment key={a.date + a.time}>
                {i > 0 && ', '}
                <button type="button" className="link-name" onClick={() => { setForm(f => ({ ...f, date: a.date, time: a.time })); setConflict(null); }}>
                  {a.date !== form.date ? `${fmtDay(a.date)} ` : ''}{fmtTime(a.time)}
                </button>
              </React.Fragment>
            ))}.</>}
            {' '}You can still book it anyway.
          </Notice>
        )}
        {error && <Notice type="error">{error}</Notice>}
      </form>
    </Modal>
  );
}

function useDepositAction(setBookings) {
  const toast = useToast();
  return useCallback(async (bookingId, action) => {
    const endpoint = { 'no-show': 'no-show', refund: 'refund' }[action] || 'waive-deposit';
    try {
      const data = await api(`/api/bookings/${bookingId}/${endpoint}`, { method: 'POST' });
      setBookings(bs => bs.map(b => b.id === bookingId ? data.booking : b));
      toast({ 'no-show': 'Deposit charged', refund: 'Payment refunded' }[action] || 'Deposit waived');
    } catch (err) {
      toast(err.message, 'error');
    }
  }, [setBookings, toast]);
}

// ── Date picker with previous / next day ─────────────────────────────────────
function DateNav({ value, onChange, idPrefix, label = 'Pick a date' }) {
  const today = localISODate();
  const shift = n => onChange(localISODate(addDays(new Date(`${value}T12:00:00`), n)));
  return (
    <div className="date-nav">
      <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label="Previous day" title="Previous day" onClick={() => shift(-1)}>
        <Icon name="chevronLeft" />
      </button>
      <input id={`${idPrefix}-date`} type="date" className="input input--date" aria-label={label} value={value}
        onChange={e => e.target.value && onChange(e.target.value)} />
      <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label="Next day" title="Next day" onClick={() => shift(1)}>
        <Icon name="chevronRight" />
      </button>
      {value !== today && <button type="button" className="btn btn--secondary btn--sm" onClick={() => onChange(today)}>Today</button>}
    </div>
  );
}

const sortByTime = list => list.slice().sort((x, y) => timeToMinutes(x.appointment_time) - timeToMinutes(y.appointment_time));
const isCancelled = b => ['cancelled', 'canceled'].includes(String(b.status || '').toLowerCase());

// ── Dashboard home ────────────────────────────────────────────────────────────
const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function DashboardHome({ business, go, queue }) {
  const [analytics, setAnalytics] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [adding, setAdding] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // The day's book: today by default, any date from the picker
  const [bookDate, setBookDate] = useState(localISODate());
  const [dayBookings, setDayBookings] = useState(null);
  const [dayLoading, setDayLoading] = useState(false);
  const [dayError, setDayError] = useState('');

  useEffect(() => {
    Promise.all([api('/api/analytics'), api('/api/bookings?sort=recent&limit=6')])
      .then(([a, b]) => { setAnalytics(a); setBookings(b.bookings || []); })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, [reloadKey]);

  useEffect(() => {
    if (bookDate === localISODate()) { setDayBookings(null); setDayError(''); return; } // today comes with the analytics (walk-ins included)
    let stale = false;
    setDayLoading(true);
    setDayError('');
    api(`/api/bookings?date=${bookDate}&limit=500`)
      .then(d => { if (!stale) setDayBookings(sortByTime((d.bookings || []).filter(b => !isCancelled(b)))); })
      .catch(err => { if (!stale) setDayError(err.message); })
      .finally(() => { if (!stale) setDayLoading(false); });
    return () => { stale = true; };
  }, [bookDate, reloadKey]);

  if (loading) return <Spinner />;
  if (error) return <div className="page-content"><Notice type="error">{error}</Notice></div>;

  const a = analytics || {};
  const today = sortByTime(Array.isArray(a.todayBookings) ? a.todayBookings : []);
  const isToday = bookDate === localISODate();
  const dayList = isToday ? today : (dayBookings || []);
  const dayLabel = new Date(`${bookDate}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', ...(bookDate.slice(0, 4) !== String(new Date().getFullYear()) ? { year: 'numeric' } : {}) });
  const upcoming = Array.isArray(a.upcomingBookings) ? a.upcomingBookings.length : 0;
  const thisMonth = a.totalBookingsThisMonth ?? 0;
  const lastMonth = a.totalBookingsLastMonth ?? 0;
  const diff = thisMonth - lastMonth;

  const dayCounts = Object.fromEntries((a.busiestDays || []).map(d => [d.day, d.count]));
  const week = WEEK.map(d => ({ label: d, count: dayCounts[d] || 0 }));
  const services = (a.popularServices || []).slice(0, 5).map(s => ({ label: s.service, count: s.count }));

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const ownerFirst = (business?.owner_name || '').split(' ')[0];

  return (
    <div className="page-content">
      {adding && <AddBookingDialog business={business} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); setReloadKey(k => k + 1); }} />}
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
      <div>
        <h2 style={{ fontSize: 22, fontWeight: 800 }}>{greeting}{ownerFirst ? `, ${ownerFirst}` : ''}.</h2>
        <p className="muted" style={{ marginTop: 4 }}>
          {today.length === 0
            ? 'Nothing booked for today yet. Bimbly is answering your calls.'
            : `You have ${today.length} appointment${today.length === 1 ? '' : 's'} today.`}
        </p>
      </div>
        <button className="btn btn--primary" onClick={() => setAdding(true)}><Icon name="plus" /> Add booking</button>
      </div>

      <div className="stats-row">
        <StatCard icon="calendar" label="Today" value={today.length} sub={today.length === 1 ? 'appointment' : 'appointments'} />
        <StatCard icon="clock" label="Next 7 days" value={upcoming} sub="upcoming bookings" />
        <StatCard icon="trend" label="This month" value={thisMonth}
          sub={lastMonth || thisMonth ? <><span className={diff >= 0 ? 'trend-up' : 'trend-down'}>{diff >= 0 ? '+' : ''}{diff}</span> vs last month</> : 'bookings, including upcoming'} />
        <StatCard icon="dollar" label="Est. revenue" value={fmtMoney(a.revenueEstimateThisMonth)} sub="booked this month, at your prices, no-shows left out" />
      </div>

      <div className="grid-home">
        <Card title={isToday ? "Today's book" : 'Day book'} description={`${dayLabel}${!dayLoading && !dayError ? ` · ${dayList.length} appointment${dayList.length === 1 ? '' : 's'}` : ''}`}
          action={<DateNav value={bookDate} onChange={setBookDate} idPrefix="home-book" label="Show the book for a date" />}
          footer={<button className="btn btn--secondary btn--sm" onClick={() => go('bookings', bookDate)}>Open in Bookings</button>} flush>
          {dayLoading ? <Spinner /> : dayError ? <div className="card-body"><Notice type="error">{dayError}</Notice></div> : dayList.length === 0 ? (
            <EmptyState icon="calendar" title={isToday ? 'No appointments today' : `No appointments on ${dayLabel}`}
              sub={isToday ? 'New bookings show up here as soon as Bimbly takes the call.' : 'Pick another day, or add a booking.'} />
          ) : (
            <ul className="daybook">
              {dayList.map(b => (
                <li key={b.id} className="daybook-row">
                  <span className="daybook-time">{fmtTime(b.appointment_time)}</span>
                  <div className="daybook-body">
                    <div className="daybook-name">{b.customer_name || 'Unknown caller'}</div>
                    <div className="daybook-meta">{[fmtServices(b.service_ids), b.preferred_barber && `with ${b.preferred_barber}`].filter(Boolean).join(' · ')}</div>
                  </div>
                  <div className="daybook-aside row" style={{ gap: 6 }}><BookedBy booking={b} /><StatusBadge status={b.status} /></div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="stack">
          {queue.length > 0 && (
            <Card title="Walk-ins waiting" badge={<span className="badge badge--amber">{queue.length}</span>}
              action={<button className="btn btn--secondary btn--sm" onClick={() => go('queue')}>Manage</button>} flush>
              <ul className="daybook">
                {queue.slice(0, 4).map(entry => {
                  const waited = Math.max(0, Math.floor((Date.now() - new Date(entry.created_at).getTime()) / 60000));
                  return (
                    <li key={entry.id} className="daybook-row">
                      <span className="daybook-time">#{entry.position}</span>
                      <div className="daybook-body">
                        <div className="daybook-name">{entry.customer_name}</div>
                        <div className="daybook-meta">{entry.service || 'Walk-in'} · waiting {waited} min</div>
                      </div>
                      <div className="daybook-aside">
                        <span className={`badge ${entry.status === 'notified' ? 'badge--green' : 'badge--amber'}`}>{entry.status === 'notified' ? 'Notified' : 'Waiting'}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
          <Card title="Busiest days" description="Last 8 weeks and upcoming">
            <BarChart data={week} />
          </Card>
          <Card title="Popular services" description="Last 8 weeks and upcoming">
            <BarChart data={services} />
          </Card>
          <Card title="Recent bookings" description="Newest first" action={<button className="btn btn--secondary btn--sm" onClick={() => go('bookings')}>View all</button>} flush>
            {bookings.length === 0 ? (
              <EmptyState icon="phone" title="No bookings yet" sub="Your AI receptionist is ready to take calls." />
            ) : (
              <ul className="daybook recent-list">
                {bookings.map(b => (
                  <li key={b.id} className="daybook-row">
                    <span className="daybook-time recent-when">
                      <span>{fmtDay(b.appointment_date)}</span>
                      <span className="recent-time">{fmtTime(b.appointment_time)}</span>
                    </span>
                    <div className="daybook-body">
                      <div className="cell-name recent-name">{b.customer_name || 'Unknown caller'}</div>
                      <div className="daybook-meta">{[fmtServices(b.service_ids), b.preferred_barber && `with ${b.preferred_barber}`].filter(Boolean).join(' · ')}</div>
                    </div>
                    <div className="daybook-aside"><BookedBy booking={b} /></div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

// ── Bookings page ─────────────────────────────────────────────────────────────
const BOOKING_FILTERS = [
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'today',    label: 'Today' },
  { id: 'week',     label: 'Last 7 days' },
  { id: 'month',    label: 'Last 30 days' },
];

const isISODate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

function BookingsPage({ business, clients, go, initialDate }) {
  const [adding, setAdding] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // A date in the address (#/bookings/2026-11-30) opens that day
  const [filter, setFilter] = useState(isISODate(initialDate) ? 'date' : 'upcoming');
  const [pickedDate, setPickedDate] = useState(isISODate(initialDate) ? initialDate : localISODate());
  useEffect(() => {
    if (isISODate(initialDate)) { setFilter('date'); setPickedDate(initialDate); }
  }, [initialDate]);
  const pickDate = d => { setPickedDate(d); setFilter('date'); };
  const team = normalizeTeam(business && (business.team_members || business.barbers)).filter(m => m.name);
  const [member, setMember] = useState('');          // '' = everyone, '__none' = no team member
  const [view, setView] = useState(() => { try { return localStorage.getItem('bimbly_bookings_view') || 'list'; } catch { return 'list'; } });
  const chooseView = v => { setView(v); try { localStorage.setItem('bimbly_bookings_view', v); } catch {} };
  const onBookingChange = updated => setBookings(bs => bs.map(b => b.id === updated.id ? updated : b));
  const [search, setSearch] = useState('');
  const onDepositAction = useDepositAction(setBookings);

  useEffect(() => {
    setLoading(true);
    setError('');
    const today = new Date();
    const t = localISODate(today);
    let query = '/api/bookings?limit=200';
    if (filter === 'date') query = `/api/bookings?limit=500&date=${pickedDate}`;
    else if (filter === 'today') query += `&date=${t}`;
    else if (filter === 'upcoming') query += `&from=${t}&to=${localISODate(addDays(today, 90))}`;
    else if (filter === 'week') query += `&from=${localISODate(addDays(today, -7))}&to=${t}`;
    else query += `&from=${localISODate(addDays(today, -30))}&to=${t}`;
    api(query)
      .then(d => {
        let list = d.bookings || [];
        if (filter === 'upcoming' || filter === 'today' || filter === 'date') {
          list = list.slice().sort((a, b) =>
            (a.appointment_date || '').localeCompare(b.appointment_date || '') || timeToMinutes(a.appointment_time) - timeToMinutes(b.appointment_time));
        }
        setBookings(list);
      })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, [filter, pickedDate, reloadKey]);

  const q = search.trim().toLowerCase();
  const onTeam = name => team.some(m => m.name.toLowerCase() === String(name || '').trim().toLowerCase());
  const shown = bookings
    .filter(b => !q || [b.customer_name, b.customer_phone, fmtServices(b.service_ids), b.preferred_barber, bookedByLabel(b).text].some(v => String(v || '').toLowerCase().includes(q)))
    .filter(b => !member || (member === '__none' ? !onTeam(b.preferred_barber) : String(b.preferred_barber || '').toLowerCase() === member.toLowerCase()));

  const emptyCopy = {
    upcoming: ['Nothing booked ahead yet', 'Upcoming appointments appear here as Bimbly books them.'],
    today:    ['No appointments today', 'Bookings for today will show up here.'],
    week:     ['No bookings in the last 7 days', 'Try a longer date range.'],
    month:    ['No bookings in the last 30 days', 'Once customers call, their bookings show up here.'],
    date:     [`No bookings on ${fmtDate(pickedDate, { weekday: 'long', month: 'long', day: 'numeric' })}`, 'Pick another day with the arrows or the date box.'],
  }[filter];

  return (
    <div className="page-content page-wide">
      <section className="card filter-bar" aria-label="Filter bookings">
        <div className="filter-row">
          <div className="filter-group">
            <div className="segmented" role="tablist" aria-label="Date range">
              {BOOKING_FILTERS.map(f => (
                <button key={f.id} role="tab" aria-selected={filter === f.id} className={`segment ${filter === f.id ? 'active' : ''}`} onClick={() => setFilter(f.id)}>
                  {f.label}
                </button>
              ))}
              <button role="tab" aria-selected={filter === 'date'} className={`segment ${filter === 'date' ? 'active' : ''}`} onClick={() => pickDate(pickedDate)}>
                <Icon name="calendar" />Pick a date
              </button>
            </div>
            {filter === 'date' && <DateNav value={pickedDate} onChange={pickDate} idPrefix="bookings" label="Show bookings for a date" />}
          </div>
          <button className="btn btn--primary filter-end" onClick={() => setAdding(true)}><Icon name="plus" /> Add booking</button>
        </div>
        <div className="filter-row filter-row--sub">
          <div className="search">
            <Icon name="search" />
            <input className="input" type="search" placeholder="Search name, phone or service" aria-label="Search bookings" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          {team.length > 1 && (
            <>
              <select className="select select--sm" aria-label="Team member" value={member} onChange={e => setMember(e.target.value)}>
                <option value="">All team members</option>
                {team.map(m => <option key={m.name} value={m.name}>{m.role ? `${m.name} · ${m.role}` : m.name}</option>)}
                <option value="__none">No team member chosen</option>
              </select>
              <div className="segmented filter-end" role="tablist" aria-label="View">
                <button role="tab" aria-selected={view === 'list'} className={`segment ${view === 'list' ? 'active' : ''}`} onClick={() => chooseView('list')}>List</button>
                <button role="tab" aria-selected={view === 'team'} className={`segment ${view === 'team' ? 'active' : ''}`} onClick={() => chooseView('team')}>By team member</button>
              </div>
            </>
          )}
        </div>
      </section>
      {adding && <AddBookingDialog business={business} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); setReloadKey(k => k + 1); }} />}

      {error && <Notice type="error">{error}</Notice>}

      {!loading && view === 'team' && team.length > 1 ? (
        <BookingsByTeam bookings={shown} team={team} member={member} onBookingChange={onBookingChange}
          onDepositAction={isStaff() ? undefined : onDepositAction}
          showDates={filter !== 'today' && filter !== 'date'}
          emptyTitle={q ? 'No matches' : emptyCopy[0]} />
      ) : (
      <section className="card">
        {loading ? <Spinner /> : (
          <>
            <BookingsTable
              bookings={shown}
              onDepositAction={isStaff() ? undefined : onDepositAction}
              onBookingChange={onBookingChange}
              emptyTitle={q ? 'No matches' : emptyCopy[0]}
              emptySub={q ? 'Try a different name, phone number or service.' : emptyCopy[1]}
              onClientClick={b => {
                const match = clients.find(c => phoneKey(c.phone) === phoneKey(b.customer_phone));
                if (match) go('client', match.id);
                else go('clients', b.customer_phone);
              }}
            />
            {shown.length > 0 && <div className="table-foot">{shown.length} booking{shown.length === 1 ? '' : 's'}</div>}
          </>
        )}
      </section>
      )}
    </div>
  );
}

// Bookings grouped by team member: one card each, in time order
function BookingsByTeam({ bookings, team, member, onBookingChange, onDepositAction, showDates, emptyTitle }) {
  const [onMoneyClick, moneyDialogs] = useMoneyDialogs(onDepositAction);
  const [toCancel, setToCancel] = useState(null);
  const [toAssign, setToAssign] = useState(null);
  const [toEdit, setToEdit] = useState(null);
  const key = n => String(n || '').trim().toLowerCase();
  // All team members, one member, or (for "__none") only the no-team-member group
  const groups = team
    .filter(m => (member === '__none' ? false : !member || key(m.name) === key(member)))
    .map(m => ({ name: m.name, role: m.role, list: bookings.filter(b => key(b.preferred_barber) === key(m.name)) }));
  const unassigned = bookings.filter(b => !team.some(m => key(m.name) === key(b.preferred_barber)));
  if ((!member || member === '__none') && unassigned.length) groups.push({ name: 'No team member chosen', role: '', list: unassigned, none: true });
  const sorted = list => list.slice().sort((a, b) =>
    (a.appointment_date || '').localeCompare(b.appointment_date || '') || timeToMinutes(a.appointment_time) - timeToMinutes(b.appointment_time));

  if (!bookings.length) return <section className="card"><EmptyState icon="calendar" title={emptyTitle} sub="Try another date or team member." /></section>;
  return (
    <div className="team-board">
      {groups.map(g => {
        const active = g.list.filter(b => !isCancelled(b)).length;
        return (
          <Card key={g.name} title={g.name} description={`${g.role ? g.role + ' · ' : ''}${active} booking${active === 1 ? '' : 's'}`} flush>
            {g.list.length === 0 ? (
              <div className="list-empty">Nothing booked.</div>
            ) : (
              <ul className="team-list">
                {sorted(g.list).map(b => (
                  <li key={b.id} className={`team-row ${isCancelled(b) ? 'is-cancelled' : ''}`}>
                    <div className="team-row-when">
                      {showDates && <span className="team-row-day">{fmtDay(b.appointment_date)}</span>}
                      <span className="team-row-time" title={fmtTimeRange(b)}>{fmtTime(b.appointment_time)}</span>
                    </div>
                    <div className="team-row-body">
                      <div className="team-row-top">
                        <span className="team-row-name">{b.customer_name || 'Unknown caller'}</span>
                        <StatusBadge status={b.status} />
                      </div>
                      <div className="team-row-service">{fmtServices(b.service_ids) || 'Appointment'}{parseInt(b.duration_minutes, 10) > 0 && <span className="muted"> · {fmtLength(b.duration_minutes)}</span>}</div>
                      {((b.payment_status && b.payment_status !== 'none') || (b.deposit_status && b.deposit_status !== 'none')) && (
                        <div className="team-row-money"><PaymentBadge booking={b} /><DepositBadge status={b.deposit_status} /></div>
                      )}
                    </div>
                    <div className="team-row-actions">
                      <BookingActions booking={b} onChange={onBookingChange} onCancelClick={setToCancel} onAssignClick={setToAssign} onEditClick={setToEdit} onMoneyClick={onMoneyClick} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        );
      })}
      {toCancel && <CancelBookingDialog booking={toCancel} onClose={() => setToCancel(null)} onCancelled={onBookingChange} />}
      {toAssign && <AssignMemberDialog booking={toAssign} onClose={() => setToAssign(null)} onAssigned={onBookingChange} />}
      {toEdit && <EditBookingDialog booking={toEdit} onClose={() => setToEdit(null)} onSaved={onBookingChange} />}
      {moneyDialogs}
    </div>
  );
}

// ── Walk-in queue page ────────────────────────────────────────────────────────
function QueuePage({ business, go, onQueueChange }) {
  const toast = useToast();
  const [queue, setQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState({});
  const [, tick] = useState(0);

  const fetchQueue = useCallback(() => {
    return api('/api/queue')
      .then(d => { setQueue(d.queue || []); onQueueChange && onQueueChange(d.queue || []); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [onQueueChange]);

  useEffect(() => {
    fetchQueue();
    const poll = setInterval(fetchQueue, 15000);
    const clock = setInterval(() => tick(n => n + 1), 60000);
    return () => { clearInterval(poll); clearInterval(clock); };
  }, [fetchQueue]);

  const act = async (entry, endpoint, doneText) => {
    setBusy(s => ({ ...s, [entry.id]: endpoint }));
    try {
      await api(`/api/queue/${entry.id}/${endpoint}`, { method: 'POST' });
      if (endpoint === 'notify') {
        setQueue(q => q.map(e => e.id === entry.id ? { ...e, status: 'notified' } : e));
      } else {
        setQueue(q => q.filter(e => e.id !== entry.id));
      }
      toast(doneText);
      fetchQueue();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(s => ({ ...s, [entry.id]: null }));
    }
  };

  if (loading) return <Spinner />;

  return (
    <div className="page-content">
      <div className="toolbar">
        <p className="muted">
          {queue.length === 0 ? 'No one is waiting.' : <><strong style={{ color: 'var(--graphite)' }}>{queue.length}</strong> {queue.length === 1 ? 'person' : 'people'} in line. Updates every 15 seconds.</>}
        </p>
        <span className="spacer"></span>
        <button className="btn btn--secondary" onClick={() => { setLoading(true); fetchQueue(); }}><Icon name="refresh" />Refresh</button>
      </div>

      {!business?.queue_enabled && (
        <Notice type="warn">
          Walk-in check-in is turned off.{isStaff() ? ' The shop owner can turn it on in Settings.' : <> <button className="btn-link" onClick={() => go('settings', 'walkins')}>Turn it on in Settings</button> to get your QR code.</>}
        </Notice>
      )}

      <section className="card">
        {queue.length === 0 ? (
          <EmptyState icon="queue" title="The line is empty"
            sub="Customers join by scanning your walk-in QR code. You'll see them here with how long they've waited."
            action={isStaff() ? null : <button className="btn btn--secondary" onClick={() => go('settings', 'walkins')}>Get the QR code</button>} />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>#</th><th>Customer</th><th>Service</th><th>Team member</th><th>Waiting</th><th>Status</th><th className="col-actions">Actions</th></tr>
              </thead>
              <tbody>
                {queue.map(entry => {
                  const waited = Math.max(0, Math.floor((Date.now() - new Date(entry.created_at).getTime()) / 60000));
                  const working = busy[entry.id];
                  return (
                    <tr key={entry.id}>
                      <td className="cell-name num">{entry.position}</td>
                      <td>
                        <div className="cell-name">{entry.customer_name}</div>
                        <div className="cell-sub num">{fmtPhone(entry.customer_phone)}</div>
                      </td>
                      <td>{entry.service || <span className="muted">-</span>}</td>
                      <td>{entry.preferred_barber || <span className="muted">Anyone</span>}</td>
                      <td className="num" style={{ color: waited > 20 ? 'var(--stamp-btn)' : undefined, fontWeight: waited > 20 ? 700 : 400 }}>{waited} min</td>
                      <td><span className={`badge ${entry.status === 'notified' ? 'badge--green' : 'badge--amber'}`}>{entry.status === 'notified' ? 'Notified' : 'Waiting'}</span></td>
                      <td className="col-actions">
                        <div className="table-actions">
                          {entry.status === 'waiting' && !isStaff() && (
                            <button className="btn btn--primary btn--sm" disabled={!!working} onClick={() => act(entry, 'notify', `Texted ${entry.customer_name}`)}>
                              <Icon name="bell" />{working === 'notify' ? 'Texting…' : 'Notify'}
                            </button>
                          )}
                          <button className="btn btn--secondary btn--sm" disabled={!!working} onClick={() => act(entry, 'serve', `${entry.customer_name} marked as served`)}>
                            <Icon name="check" />Served
                          </button>
                          <button className="btn btn--secondary btn--sm" disabled={!!working} onClick={() => act(entry, 'no-show', `${entry.customer_name} marked as a no-show`)}>
                            <Icon name="alert" />No-show
                          </button>
                          {!isStaff() && (
                            <button className="btn btn--ghost btn--sm btn--icon" disabled={!!working} title="Remove from line" aria-label={`Remove ${entry.customer_name}`}
                              onClick={() => act(entry, 'remove', `${entry.customer_name} removed`)}>
                              <Icon name="x" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

// ── Clients ───────────────────────────────────────────────────────────────────
function parseTags(s) {
  return s ? s.split(',').map(t => t.trim()).filter(Boolean) : [];
}

function ClientsPage({ clients, setClients, go, initialSearch }) {
  const toast = useToast();
  const [search, setSearch] = useState(initialSearch || '');
  const [tagFilter, setTagFilter] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', notes: '', tags: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { setSearch(initialSearch || ''); }, [initialSearch]);

  const allTags = [...new Set(clients.flatMap(c => c.tags || []))].sort();
  const q = search.trim().toLowerCase();
  const filtered = clients.filter(c => {
    const matchSearch = !q || (c.name || '').toLowerCase().includes(q) || (c.phone || '').includes(q.replace(/[^\d+]/g, '') || q);
    const matchTag = !tagFilter || (c.tags || []).includes(tagFilter);
    return matchSearch && matchTag;
  });

  async function handleCreate(e) {
    e.preventDefault();
    setSaving(true); setError('');
    try {
      const d = await api('/api/clients', {
        method: 'POST',
        body: JSON.stringify({ name: form.name.trim(), phone: form.phone.trim(), notes: form.notes || undefined, tags: parseTags(form.tags) }),
      });
      setClients(prev => [d.client, ...prev]);
      setShowForm(false);
      setForm({ name: '', phone: '', notes: '', tags: '' });
      toast(`${d.client.name} added`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-content">
      <div className="toolbar">
        <div className="search">
          <Icon name="search" />
          <input className="input" type="search" placeholder="Search by name or phone" aria-label="Search clients" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        {allTags.length > 0 && (
          <select className="select" style={{ width: 'auto', minWidth: 150 }} aria-label="Filter by tag" value={tagFilter} onChange={e => setTagFilter(e.target.value)}>
            <option value="">All tags</option>
            {allTags.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        )}
        <span className="spacer"></span>
        {!showForm && !isStaff() && <button className="btn btn--primary" onClick={() => setShowForm(true)}><Icon name="plus" />Add client</button>}
      </div>

      {showForm && (
        <form onSubmit={handleCreate}>
          <Card title="New client" description="Clients are also added automatically when someone books by phone."
            footer={<>
              {error && <span className="status status--error">{error}</span>}
              <button type="button" className="btn btn--secondary" onClick={() => { setShowForm(false); setError(''); }}>Cancel</button>
              <button type="submit" className="btn btn--primary" disabled={saving}>{saving ? 'Adding…' : 'Add client'}</button>
            </>}>
            <div className="form-grid">
              <Field label="Name" htmlFor="c-name">
                <input id="c-name" className="input" required autoFocus value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              </Field>
              <Field label="Phone" htmlFor="c-phone" hint="Include the area code, e.g. 416 555 0123">
                <input id="c-phone" className="input" type="tel" required value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} />
              </Field>
              <Field label="Tags" optional htmlFor="c-tags" hint="Separate with commas, e.g. VIP, regular" className="span-2">
                <input id="c-tags" className="input" value={form.tags} onChange={e => setForm(f => ({ ...f, tags: e.target.value }))} />
              </Field>
              <Field label="Notes" optional htmlFor="c-notes" className="span-2">
                <textarea id="c-notes" className="textarea" value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} />
              </Field>
            </div>
          </Card>
        </form>
      )}

      <section className="card">
        {filtered.length === 0 ? (
          clients.length === 0
            ? <EmptyState icon="users" title="No clients yet" sub="Everyone who books through Bimbly is added here automatically, with their visit history." />
            : <EmptyState icon="search" title="No matches" sub="Try a different name or phone number." />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>Client</th><th>Last visit</th><th className="col-num">Visits</th><th>Usual service</th><th>Usual team member</th><th>Tags</th></tr>
                </thead>
                <tbody>
                  {filtered.map(c => (
                    <tr key={c.id} className="is-clickable" onClick={() => go('client', c.id)}>
                      <td>
                        <button className="link-name" onClick={e => { e.stopPropagation(); go('client', c.id); }}>{c.name}</button>
                        <div className="cell-sub num">{fmtPhone(c.phone) || '-'}</div>
                      </td>
                      <td className="nowrap">{c.last_visit ? fmtDate(c.last_visit) : <span className="muted">-</span>}</td>
                      <td className="col-num">{c.visit_count || 0}</td>
                      <td>{c.preferred_service || <span className="muted">-</span>}</td>
                      <td>{c.preferred_barber || <span className="muted">-</span>}</td>
                      <td>
                        <div className="row" style={{ gap: 4 }}>
                          {(c.tags || []).length ? c.tags.map(t => <span key={t} className="badge badge--blue">{t}</span>) : <span className="muted">-</span>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="table-foot">Showing {filtered.length} of {clients.length} client{clients.length === 1 ? '' : 's'}</div>
          </>
        )}
      </section>
    </div>
  );
}

function ClientProfilePage({ clientId, setClients, go }) {
  const toast = useToast();
  const [client, setClient] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', notes: '', tags: '' });
  const [saving, setSaving] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const onDepositAction = useDepositAction(setBookings);

  useEffect(() => {
    if (!clientId) { go('clients'); return; }
    setLoading(true);
    api(`/api/clients/${clientId}`)
      .then(d => {
        if (!d.client) { go('clients'); return; }
        setClient(d.client);
        setBookings(d.bookings || []);
        setForm({ name: d.client.name, notes: d.client.notes || '', tags: (d.client.tags || []).join(', ') });
      })
      .catch(() => go('clients'))
      .finally(() => setLoading(false));
  }, [clientId]);

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true); setError('');
    try {
      const d = await api(`/api/clients/${clientId}`, {
        method: 'PUT',
        body: JSON.stringify({ name: form.name.trim(), notes: form.notes || null, tags: parseTags(form.tags) }),
      });
      setClient(d.client);
      setClients(prev => prev.map(c => c.id === clientId ? { ...c, ...d.client } : c));
      setEditing(false);
      toast('Client updated');
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      await api(`/api/clients/${clientId}`, { method: 'DELETE' });
      setClients(prev => prev.filter(c => c.id !== clientId));
      toast(`${client.name} deleted`);
      go('clients');
    } catch (err) {
      toast(err.message, 'error');
      setDeleting(false);
      setConfirmDel(false);
    }
  }

  if (loading) return <Spinner />;
  if (!client) return null;

  const stats = [
    { label: 'Visits', value: client.visit_count ?? 0 },
    { label: 'Last visit', value: client.last_visit ? fmtDate(client.last_visit) : '-' },
    { label: 'Usual service', value: client.preferred_service || '-' },
    { label: 'Usual team member', value: client.preferred_barber || '-' },
  ];

  return (
    <div className="page-content page-narrow" style={{ maxWidth: 1040 }}>
      <button className="btn btn--ghost back-link" onClick={() => go('clients')}><Icon name="back" />All clients</button>

      {editing ? (
        <form onSubmit={handleSave}>
          <Card title="Edit client"
            footer={<>
              {error && <span className="status status--error">{error}</span>}
              <button type="button" className="btn btn--secondary" onClick={() => { setEditing(false); setError(''); }}>Cancel</button>
              <button type="submit" className="btn btn--primary" disabled={saving}>{saving ? 'Saving…' : 'Save client'}</button>
            </>}>
            <div className="form-grid">
              <Field label="Name" htmlFor="e-name">
                <input id="e-name" className="input" required value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              </Field>
              <Field label="Phone" hint="Phone numbers can't be changed.">
                <input className="input" value={fmtPhone(client.phone)} disabled />
              </Field>
              <Field label="Tags" optional htmlFor="e-tags" hint="Separate with commas" className="span-2">
                <input id="e-tags" className="input" value={form.tags} onChange={e => setForm(f => ({ ...f, tags: e.target.value }))} />
              </Field>
              <Field label="Notes" optional htmlFor="e-notes" className="span-2">
                <textarea id="e-notes" className="textarea" value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} />
              </Field>
            </div>
          </Card>
        </form>
      ) : (
        <section className="card">
          <div className="card-body stack">
            <div className="profile-head">
              <div className="avatar" aria-hidden="true">{initials(client.name)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h2 className="profile-name">{client.name}</h2>
                <div className="muted num">{fmtPhone(client.phone)}</div>
                {(client.tags || []).length > 0 && (
                  <div className="tag-list">{client.tags.map(t => <span key={t} className="badge badge--blue">{t}</span>)}</div>
                )}
              </div>
              <div className="row">
                {!isStaff() && <>
                  <button className="btn btn--secondary" onClick={() => setEditing(true)}><Icon name="edit" />Edit</button>
                  <button className="btn btn--danger-outline" onClick={() => setConfirmDel(true)}><Icon name="trash" />Delete</button>
                </>}
              </div>
            </div>
            <div className="mini-stats">
              {stats.map(s => (
                <div key={s.label} className="mini-stat">
                  <div className="mini-stat-label">{s.label}</div>
                  <div className="mini-stat-value">{s.value}</div>
                </div>
              ))}
            </div>
            {client.notes && <div className="note-box">{client.notes}</div>}
          </div>
        </section>
      )}

      <Card title="Booking history" flush>
        <BookingsTable bookings={bookings} showCustomer={false} onDepositAction={isStaff() ? undefined : onDepositAction}
          onBookingChange={updated => setBookings(bs => bs.map(b => b.id === updated.id ? updated : b))}
          emptyTitle="No bookings yet" emptySub="This client's appointments will show up here." />
      </Card>

      {confirmDel && (
        <ConfirmDialog title={`Delete ${client.name}?`} confirmLabel="Delete client" busy={deleting}
          onCancel={() => setConfirmDel(false)} onConfirm={handleDelete}>
          The client record will be removed. Their past bookings stay in your booking history.
        </ConfirmDialog>
      )}
    </div>
  );
}

// ── Settings ──────────────────────────────────────────────────────────────────
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
// Must match DEFAULT_DAY_HOURS in server/availabilityService.js
const DEFAULT_HOURS = { open: '09:00', close: '18:00', closed: false };

const TIMEZONES = [
  ['America/Toronto', 'Eastern Time (Toronto)'],
  ['America/Halifax', 'Atlantic Time (Halifax)'],
  ['America/St_Johns', 'Newfoundland Time (St. John\'s)'],
  ['America/Winnipeg', 'Central Time (Winnipeg)'],
  ['America/Regina', 'Saskatchewan (Regina)'],
  ['America/Edmonton', 'Mountain Time (Calgary)'],
  ['America/Vancouver', 'Pacific Time (Vancouver)'],
];

const SETTINGS_TABS = [
  { id: 'business', label: 'Business' },
  { id: 'hours',    label: 'Hours' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'services', label: 'Services' },
  { id: 'team',     label: 'Team' },
  { id: 'booking',  label: 'Booking page' },
  { id: 'payments', label: 'Payments', when: b => b.payments_available },
  { id: 'walkins',  label: 'Walk-ins' },
  { id: 'account',  label: 'Account' },
];

function SettingsPage({ tab, go, onBusinessUpdated }) {
  const [business, setBusiness] = useState(null);
  const [services, setServices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const tabs = SETTINGS_TABS.filter(t => !t.when || (business && t.when(business)));
  const wanted = tab === 'deposits' ? 'payments' : tab;
  const current = tabs.some(t => t.id === wanted) ? wanted : 'business';

  useEffect(() => {
    Promise.all([api('/api/business'), api('/api/services')])
      .then(([b, s]) => {
        setBusiness(b.business || b);
        setServices(s.services || []);
      })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const patchBusiness = useCallback(patch => {
    setBusiness(b => ({ ...b, ...patch }));
    onBusinessUpdated && onBusinessUpdated(patch);
  }, [onBusinessUpdated]);

  return (
    <div className="page-content page-narrow">
      <nav className="tabs" role="tablist" aria-label="Settings sections">
        {tabs.map(t => (
          <button key={t.id} role="tab" aria-selected={current === t.id} className={`tab ${current === t.id ? 'active' : ''}`}
            onClick={() => go('settings', t.id)}>
            {t.label}
          </button>
        ))}
      </nav>

      {loading ? <Spinner /> : error ? <Notice type="error">{error}</Notice> : (
        <div className="stack" key={current}>
          {current === 'business' && <BusinessSettings business={business} onSaved={patchBusiness} />}
          {current === 'hours'    && <HoursSettings business={business} onSaved={patchBusiness} go={go} />}
          {current === 'calendar' && <CalendarSettings business={business} go={go} />}
          {current === 'services' && <ServicesSettings services={services} setServices={setServices} team={normalizeTeam(business.team_members || business.barbers)} />}
          {current === 'team'     && <TeamSettings business={business} onSaved={patchBusiness} go={go} />}
          {current === 'booking'  && <BookingPageSettings business={business} onSaved={patchBusiness} go={go} />}
          {current === 'payments' && <PaymentsSettings business={business} onSaved={patchBusiness} />}
          {current === 'walkins'  && <WalkInSettings business={business} onSaved={patchBusiness} />}
          {current === 'account'  && <AccountSettings business={business} onSaved={patchBusiness} go={go} />}
        </div>
      )}
    </div>
  );
}

function CopyButton({ text, label = 'Copy', className = 'btn btn--secondary btn--sm' }) {
  const toast = useToast();
  return (
    <button className={className} onClick={async () => {
      try { await navigator.clipboard.writeText(text); toast('Copied'); }
      catch { toast('Could not copy. Select the text and copy it instead.', 'error'); }
    }}>
      <Icon name="copy" />{label}
    </button>
  );
}

function BusinessSettings({ business, onSaved }) {
  const [form, setForm] = useState({
    name: business.name || '',
    owner_name: business.owner_name || '',
    phone: business.phone || '',
    address: business.address || '',
    ai_name: business.ai_name || '',
    timezone: business.timezone || 'America/Toronto',
  });
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useStatus();
  const [dirty, markSaved] = useDirty(form);
  const set = key => e => setForm(f => ({ ...f, [key]: e.target.value }));

  const save = async () => {
    if (!form.name.trim()) { setStatus('error', 'Business name is required.'); return; }
    setSaving(true); setStatus(null);
    try {
      const saved = { ...form, owner_name: form.owner_name.trim() };
      await api('/api/business', { method: 'PUT', body: JSON.stringify(saved) });
      markSaved(saved);
      setForm(saved);
      onSaved(saved);
      setStatus('success', 'Saved');
    } catch (err) {
      setStatus('error', err.message);
    } finally { setSaving(false); }
  };

  return (
    <>
      {business.twilio_phone && (
        <Card title="Your Bimbly line" description="Forward your shop's phone to this number and your AI receptionist answers every call.">
          <div className="link-box">
            <span className="link-box-url num" style={{ fontSize: 20 }}>{fmtPhone(business.twilio_phone)}</span>
            <CopyButton text={business.twilio_phone} />
          </div>
        </Card>
      )}
      <Card title="Business details" description="Your AI receptionist uses these details when it talks to callers."
        footer={<SaveFooter saving={saving} status={status} dirty={dirty} onSave={save} />}>
        <div className="form-grid">
          <Field label="Business name" htmlFor="b-name">
            <input id="b-name" className="input" value={form.name} onChange={set('name')} />
          </Field>
          <Field label="Owner name" htmlFor="b-owner" hint="Shown on bookings you add yourself.">
            <input id="b-owner" className="input" value={form.owner_name} onChange={set('owner_name')} maxLength={100} autoComplete="name" />
          </Field>
          <Field label="Address" htmlFor="b-address" className="span-2" hint="Shared with callers who ask where you are.">
            <input id="b-address" className="input" value={form.address} onChange={set('address')} autoComplete="street-address" />
          </Field>
          <Field label="Shop phone number" htmlFor="b-phone" hint="The number customers already call.">
            <input id="b-phone" className="input" type="tel" value={form.phone} onChange={set('phone')} />
          </Field>
          <Field label="Receptionist name" htmlFor="b-ai" hint="The name it introduces itself with on calls.">
            <input id="b-ai" className="input" value={form.ai_name} onChange={set('ai_name')} placeholder="e.g. Alex" />
          </Field>
          <Field label="Time zone" htmlFor="b-tz" hint="Used for booking times and reminders.">
            <select id="b-tz" className="select" value={form.timezone} onChange={set('timezone')}>
              {!TIMEZONES.some(([v]) => v === form.timezone) && <option value={form.timezone}>{form.timezone}</option>}
              {TIMEZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        </div>
      </Card>
    </>
  );
}

function HoursSettings({ business, onSaved, go }) {
  const [hours, setHours] = useState(() => {
    const h = {};
    DAYS.forEach(d => { h[d] = { ...DEFAULT_HOURS, ...(business.business_hours?.[d] || {}) }; });
    return h;
  });
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useStatus();
  const [dirty, markSaved] = useDirty(hours);

  const update = (day, field, value) => setHours(h => ({ ...h, [day]: { ...h[day], [field]: value } }));

  const copyMonday = () => setHours(h => {
    const next = { ...h };
    DAYS.forEach(d => { if (d !== 'monday') next[d] = { ...h.monday }; });
    return next;
  });

  const save = async () => {
    const bad = DAYS.find(d => !hours[d].closed && hours[d].open >= hours[d].close);
    if (bad) { setStatus('error', `${capitalize(bad)}: closing time must be after opening time.`); return; }
    setSaving(true); setStatus(null);
    try {
      await api('/api/business', { method: 'PUT', body: JSON.stringify({ business_hours: hours }) });
      markSaved(hours);
      onSaved({ business_hours: hours });
      setStatus('success', 'Hours saved');
    } catch (err) {
      setStatus('error', err.message);
    } finally { setSaving(false); }
  };

  return (
    <Card title="Opening hours" description={<>Your AI receptionist only books appointments when you're open. For a lunch break, day off or holiday, <button className="btn-link" onClick={() => go('settings', 'calendar')}>block time in Calendar</button>.</>}
      action={<button className="btn btn--secondary btn--sm" onClick={copyMonday}><Icon name="copy" />Copy Monday to all days</button>}
      flush footer={<SaveFooter saving={saving} status={status} dirty={dirty} onSave={save} label="Save hours" />}>
      <div className="list-rows">
        {DAYS.map(day => {
          const h = hours[day];
          return (
            <div key={day} className="list-row hours-grid-row">
              <label className="day-name" htmlFor={`open-${day}`}>{capitalize(day)}</label>
              <Switch id={`open-${day}`} label={`Open on ${capitalize(day)}`} checked={!h.closed} onChange={v => update(day, 'closed', !v)} />
              {h.closed ? (
                <span className="hours-closed">Closed</span>
              ) : (
                <div className="hours-times">
                  <input type="time" className="input" aria-label={`${capitalize(day)} opening time`} value={h.open} onChange={e => update(day, 'open', e.target.value)} />
                  <span className="muted">to</span>
                  <input type="time" className="input" aria-label={`${capitalize(day)} closing time`} value={h.close} onChange={e => update(day, 'close', e.target.value)} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}


// ── Calendar (Google connection, week view, blocked time) ────────────────────
const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function minutesOf(hhmm) {
  if (!hhmm) return null;
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
}
function hhmmOf(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}
function shortTime(min) {
  const h = Math.floor(min / 60) % 24, m = min % 60;
  const ap = h >= 12 ? 'PM' : 'AM';
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${ap}`;
}
function isoAddDays(iso, n) {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return localISODate(d);
}
function mondayOf(iso) {
  const d = new Date(iso + 'T12:00:00');
  const back = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - back);
  return localISODate(d);
}

function describeBlock(b) {
  const time = b.start_time ? `${fmtTime(b.start_time.slice(0, 5))} to ${fmtTime(b.end_time.slice(0, 5))}` : 'All day';
  if (b.repeat === 'weekly') {
    const days = (b.weekdays || []).map(d => WEEKDAY_SHORT[d - 1]).join(', ');
    const range = b.end_date ? `${fmtDate(b.start_date, { month: 'short', day: 'numeric' })} to ${fmtDate(b.end_date, { month: 'short', day: 'numeric' })}` : `from ${fmtDate(b.start_date, { month: 'short', day: 'numeric' })}`;
    return { when: `Every ${days}`, time, range };
  }
  const when = b.end_date && b.end_date !== b.start_date
    ? `${fmtDate(b.start_date, { weekday: 'short', month: 'short', day: 'numeric' })} to ${fmtDate(b.end_date, { weekday: 'short', month: 'short', day: 'numeric' })}`
    : fmtDate(b.start_date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  return { when, time, range: '' };
}

function CalendarSettings({ business, go }) {
  const toast = useToast();
  const [status, setStatus] = useState(null);
  const [blocks, setBlocks] = useState([]);
  const [setupPending, setSetupPending] = useState(false);
  const [editing, setEditing] = useState(null); // block being added/edited
  const [weekKey, setWeekKey] = useState(0);    // bump to reload the week
  const members = normalizeTeam(business.team_members || business.barbers).map(m => m.name);

  const loadBlocks = useCallback(() => api('/api/calendar/blocks')
    .then(d => { setBlocks(d.blocks || []); setSetupPending(!!d.setupPending); })
    .catch(err => toast(err.message, 'error')), [toast]);

  useEffect(() => {
    api('/api/calendar/status').then(setStatus).catch(() => setStatus({ connected: false }));
    loadBlocks();
    // Coming back from Google
    const params = new URLSearchParams(window.location.search);
    const result = params.get('calendar');
    if (result) {
      const msg = {
        connected: ['Google Calendar connected', 'success'],
        cancelled: ['Google Calendar was not connected', 'error'],
        expired: ['That link expired. Please click Connect again.', 'error'],
        failed: ["We couldn't connect Google Calendar. Please try again.", 'error'],
      }[result];
      if (msg) toast(msg[0], msg[1]);
      params.delete('calendar');
      const url = new URL(window.location.href);
      url.search = params.toString();
      window.history.replaceState({}, '', url);
    }
  }, []);

  const saved = () => { loadBlocks(); setWeekKey(k => k + 1); };

  return (
    <>
      <GoogleCalendarCard status={status} setStatus={setStatus} onChange={() => setWeekKey(k => k + 1)} go={go} hasTeamCalendars={normalizeTeam(business.team_members).some(m => m.calendarId)} />
      <WeekCalendar reloadKey={weekKey} blocks={blocks} onAdd={prefill => setEditing({ ...prefill })} onEdit={b => setEditing(b)} go={go} setupPending={setupPending} />
      <BlockedTimeList blocks={blocks} setupPending={setupPending} onAdd={() => setEditing({})} onEdit={b => setEditing(b)} onDeleted={saved} />
      {editing && <BlockDialog block={editing} members={members} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); saved(); }} />}
    </>
  );
}

function GoogleCalendarCard({ status, setStatus, onChange, go, hasTeamCalendars }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const connect = async () => {
    setBusy(true);
    try {
      const d = await api('/api/calendar/connect', { method: 'POST' });
      window.location.href = d.url;
    } catch (err) {
      toast(err.message, 'error');
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      await api('/api/calendar/connection', { method: 'DELETE' });
      setStatus({ connected: false, email: null });
      setConfirm(false);
      onChange();
      toast('Google Calendar disconnected');
    } catch (err) {
      toast(err.message, 'error');
    } finally { setBusy(false); }
  };

  if (!status) return <Card title="Google Calendar"><div className="spinner" style={{ margin: '8px auto' }}></div></Card>;

  return (
    <Card title="Google Calendar"
      badge={status.connected ? <span className="badge badge--green"><Icon name="check" />Connected</span> : null}
      description={status.connected
        ? <>Bimbly checks {status.email ? <strong>{status.email}</strong> : 'your calendar'} before offering any time, on calls and on your booking page. New bookings are added to it.</>
        : 'Connect the calendar you already use. Bimbly checks it before offering any time, on calls and on your booking page, and adds new bookings to it.'}
      footer={status.connected
        ? <button className="btn btn--danger-outline" onClick={() => setConfirm(true)} disabled={busy}>Disconnect</button>
        : <button className="btn btn--primary" onClick={connect} disabled={busy}><Icon name="calendar" />{busy ? 'Opening Google…' : 'Connect Google Calendar'}</button>}>
      <p className="field-hint">
        {hasTeamCalendars
          ? 'Team members with their own calendar in Team are checked too.'
          : <>Each team member can also have their own calendar. <button className="btn-link" onClick={() => go('settings', 'team')}>Add it in Team</button>.</>}
        {!status.connected && ' Not using Google Calendar? Block time below instead.'}
      </p>
      {confirm && (
        <ConfirmDialog title="Disconnect Google Calendar?" confirmLabel="Disconnect" busy={busy} onCancel={() => setConfirm(false)} onConfirm={disconnect}>
          Bimbly will stop checking your Google Calendar and stop adding bookings to it. Your opening hours and blocked time still apply.
        </ConfirmDialog>
      )}
    </Card>
  );
}

const PX_PER_MIN = 0.9;

function WeekCalendar({ reloadKey, blocks, onAdd, onEdit, go, setupPending }) {
  const [start, setStart] = useState(() => mondayOf(localISODate()));
  const [week, setWeek] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    api(`/api/calendar/week?start=${start}`).then(setWeek).catch(err => setError(err.message));
  }, [start, reloadKey]);

  const openDays = (week?.days || []).filter(d => !d.hours.closed);
  const from = openDays.length ? Math.floor(Math.min(...openDays.map(d => minutesOf(d.hours.open))) / 60) * 60 : 9 * 60;
  const to = openDays.length ? Math.ceil(Math.max(...openDays.map(d => minutesOf(d.hours.close))) / 60) * 60 : 18 * 60;
  const hours = [];
  for (let m = from; m < to; m += 60) hours.push(m);
  const height = (to - from) * PX_PER_MIN;
  const y = min => (Math.max(from, Math.min(to, min)) - from) * PX_PER_MIN;

  const label = week ? `${fmtDate(week.days[0].date, { month: 'short', day: 'numeric' })} to ${fmtDate(week.days[6].date, { month: 'short', day: 'numeric', year: 'numeric' })}` : '';

  const clickDay = (day, e) => {
    if (setupPending) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const min = from + Math.floor((e.clientY - rect.top) / PX_PER_MIN / 30) * 30;
    onAdd({ start_date: day.date, start_time: hhmmOf(min), end_time: hhmmOf(Math.min(min + 60, 24 * 60 - 1)) });
  };

  // Side-by-side lanes, only within each group of overlapping items
  const layout = items => {
    const sorted = items.map(it => ({ ...it })).sort((a, b) => a.start - b.start || b.end - a.end);
    const out = [];
    let group = [], groupEnd = -1, lanes = [];
    const flush = () => { group.forEach(it => { it.lanes = lanes.length; out.push(it); }); group = []; lanes = []; };
    for (const it of sorted) {
      if (group.length && it.start >= groupEnd) flush();
      let lane = lanes.findIndex(end => end <= it.start);
      if (lane === -1) { lane = lanes.length; lanes.push(it.end); } else lanes[lane] = it.end;
      it.lane = lane;
      group.push(it);
      groupEnd = Math.max(groupEnd, it.end);
    }
    flush();
    return out;
  };

  return (
    <Card title="Your week"
      description={<>You're bookable when you're open (<button className="btn-link" onClick={() => go('settings', 'hours')}>Hours</button>), not blocked off, not busy in Google Calendar, and someone is free. Click an empty time to block it.</>}
      action={<div className="row">
        <button className="btn btn--secondary btn--sm btn--icon" aria-label="Previous week" onClick={() => setStart(s => isoAddDays(s, -7))}><Icon name="back" /></button>
        <button className="btn btn--secondary btn--sm" onClick={() => setStart(mondayOf(localISODate()))}>This week</button>
        <button className="btn btn--secondary btn--sm btn--icon" aria-label="Next week" onClick={() => setStart(s => isoAddDays(s, 7))}><Icon name="arrow" /></button>
      </div>}
      flush>
      {error ? <div className="card-body"><Notice type="error">{error}</Notice></div> : !week ? <Spinner /> : (
        <>
          <div className="week-label">{label}</div>
          <div className="week-scroll">
            <div className="week-grid" style={{ '--week-h': `${height}px` }}>
              <div className="week-corner"></div>
              {week.days.map((d, i) => (
                <div key={d.date} className={`week-dayhead ${d.date === week.today ? 'is-today' : ''}`}>
                  <span>{WEEKDAY_SHORT[i]}</span>
                  <strong>{Number(d.date.slice(8))}</strong>
                </div>
              ))}
              <div className="week-times">
                {hours.map(m => <div key={m} className="week-time" style={{ top: y(m) }}>{shortTime(m)}</div>)}
              </div>
              {week.days.map(d => {
                const open = minutesOf(d.hours.open), close = minutesOf(d.hours.close);
                const items = layout([
                  ...d.busy.map((b, i) => ({ ...b, key: 'g' + i, kind: 'busy' })),
                  ...d.blocks.map((b, i) => ({ ...b, key: 'k' + i, kind: 'block' })),
                  ...d.bookings.map(b => ({ ...b, key: 'b' + b.id, kind: 'booking' })),
                ].filter(it => it.end > from && it.start < to));
                return (
                  <div key={d.date} className={`week-day ${d.hours.closed ? 'is-closed' : ''}`} onClick={e => clickDay(d, e)}
                    title={setupPending ? '' : 'Click to block this time'}>
                    {hours.map(m => <div key={m} className="week-line" style={{ top: y(m) }}></div>)}
                    {d.hours.closed ? <div className="week-closed">Closed</div> : (
                      <>
                        {open > from && <div className="week-off" style={{ top: 0, height: y(open) }}></div>}
                        {close < to && <div className="week-off" style={{ top: y(close), bottom: 0 }}></div>}
                      </>
                    )}
                    {items.map(it => {
                      const blockRow = it.kind === 'block' ? blocks.find(b => b.id === it.id) : null;
                      const title = it.kind === 'booking' ? (it.name || 'Booking') : it.kind === 'block' ? (it.note || 'Blocked') : 'Busy in Google Calendar';
                      const sub = it.kind === 'booking' ? [it.service, it.member].filter(Boolean).join(' · ') : (it.member || (it.kind === 'block' ? 'Whole shop' : ''));
                      const short = y(it.end) - y(it.start) < 36;
                      return (
                        <button key={it.key} type="button"
                          className={`week-item week-item--${it.kind} ${short ? 'is-short' : ''}`}
                          style={{ top: y(it.start), height: Math.max(18, y(it.end) - y(it.start) - 2), left: `calc(${(100 / it.lanes) * it.lane}% + 2px)`, width: `calc(${100 / it.lanes}% - 4px)` }}
                          onClick={e => { e.stopPropagation(); if (blockRow) onEdit(blockRow); }}
                          title={`${title}${sub ? ' · ' + sub : ''} · ${shortTime(it.start)} to ${shortTime(it.end)}`}>
                          <span className="week-item-title">{title}</span>
                          {sub && <span className="week-item-sub">{sub}</span>}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="week-legend">
            <span><i className="lg lg--booking"></i>Booked</span>
            <span><i className="lg lg--block"></i>Blocked</span>
            {week.google.connected && <span><i className="lg lg--busy"></i>Busy in Google Calendar</span>}
            <span><i className="lg lg--off"></i>Closed</span>
          </div>
        </>
      )}
    </Card>
  );
}

function BlockedTimeList({ blocks, setupPending, onAdd, onEdit, onDeleted }) {
  const toast = useToast();
  const [toDelete, setToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const today = localISODate();
  const current = blocks.filter(b => !b.end_date || b.end_date >= today);

  const remove = async () => {
    setDeleting(true);
    try {
      await api(`/api/calendar/blocks/${toDelete.id}`, { method: 'DELETE' });
      toast('Blocked time removed');
      setToDelete(null);
      onDeleted();
    } catch (err) { toast(err.message, 'error'); }
    finally { setDeleting(false); }
  };

  return (
    <Card title="Blocked time" description="Times the AI receptionist won't book, like a lunch break, a day off or holidays."
      action={<button className="btn btn--primary btn--sm" onClick={onAdd} disabled={setupPending}><Icon name="plus" />Block time</button>} flush>
      {setupPending ? (
        <div className="card-body"><Notice>Blocked time is being set up for your account. Check back in a few minutes.</Notice></div>
      ) : current.length === 0 ? (
        <EmptyState icon="calendar" title="Nothing blocked" sub="You're bookable whenever you're open. Block time for breaks, days off or holidays." />
      ) : (
        <div className="list-rows">
          {current.map(b => {
            const d = describeBlock(b);
            return (
              <div key={b.id} className="list-row block-row">
                <div style={{ minWidth: 0 }}>
                  <div className="cell-name">{b.note || 'Blocked'}</div>
                  <div className="cell-sub">{d.when} · {d.time}{d.range ? ` · ${d.range}` : ''}</div>
                </div>
                <span className={`badge ${b.team_member ? 'badge--blue' : ''}`}>{b.team_member || 'Whole shop'}</span>
                {b.repeat === 'weekly' ? <span className="badge badge--outline">Weekly</span> : <span></span>}
                <div className="list-actions">
                  <button className="btn btn--ghost btn--sm btn--icon" aria-label="Edit" title="Edit" onClick={() => onEdit(b)}><Icon name="edit" /></button>
                  <button className="btn btn--ghost btn--sm btn--icon" aria-label="Remove" title="Remove" onClick={() => setToDelete(b)}><Icon name="trash" /></button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {toDelete && (
        <ConfirmDialog title="Remove this blocked time?" confirmLabel="Remove" busy={deleting} onCancel={() => setToDelete(null)} onConfirm={remove}>
          Customers will be able to book these times again (if you're open).
        </ConfirmDialog>
      )}
    </Card>
  );
}

function BlockDialog({ block, members, onClose, onSaved }) {
  const isEdit = !!block.id;
  const today = localISODate();
  const startDate = block.start_date || today;
  const [form, setForm] = useState({
    repeat: block.repeat || 'none',
    start_date: startDate,
    end_date: block.end_date || (block.repeat === 'weekly' ? '' : startDate),
    all_day: isEdit ? !block.start_time : false, // new blocks default to a timed break
    start_time: block.start_time ? block.start_time.slice(0, 5) : '12:00',
    end_time: block.end_time ? block.end_time.slice(0, 5) : '13:00',
    weekdays: block.weekdays && block.weekdays.length ? block.weekdays.map(Number) : [((new Date(startDate + 'T12:00:00').getDay() + 6) % 7) + 1],
    team_member: block.team_member || '',
    note: block.note || '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const toggleDay = d => set('weekdays', form.weekdays.includes(d) ? form.weekdays.filter(x => x !== d) : [...form.weekdays, d].sort());

  const save = async e => {
    e.preventDefault();
    setError('');
    if (!form.all_day && form.end_time <= form.start_time) { setError('The end time must be after the start time.'); return; }
    if (form.repeat === 'weekly' && !form.weekdays.length) { setError('Pick at least one day.'); return; }
    if (form.repeat === 'none' && form.end_date && form.end_date < form.start_date) { setError('The end date must be on or after the start date.'); return; }
    setSaving(true);
    const body = {
      repeat: form.repeat,
      start_date: form.start_date,
      end_date: form.end_date || null,
      all_day: form.all_day,
      start_time: form.all_day ? null : form.start_time,
      end_time: form.all_day ? null : form.end_time,
      weekdays: form.repeat === 'weekly' ? form.weekdays : [],
      team_member: form.team_member || null,
      note: form.note.trim() || null,
    };
    try {
      await api(isEdit ? `/api/calendar/blocks/${block.id}` : '/api/calendar/blocks', { method: isEdit ? 'PUT' : 'POST', body: JSON.stringify(body) });
      onSaved();
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  return (
    <Modal title={isEdit ? 'Edit blocked time' : 'Block time'} onClose={onClose} actions={<>
      <button className="btn btn--secondary" onClick={onClose} disabled={saving}>Cancel</button>
      <button className="btn btn--primary" form="block-form" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
    </>}>
      <form id="block-form" className="stack block-form" style={{ gap: 16 }} onSubmit={save}>
        <div className="segmented" role="tablist" aria-label="Repeat">
          <button type="button" role="tab" aria-selected={form.repeat === 'none'} className={`segment ${form.repeat === 'none' ? 'active' : ''}`} onClick={() => setForm(f => ({ ...f, repeat: 'none', end_date: f.end_date || f.start_date }))}>One time</button>
          <button type="button" role="tab" aria-selected={form.repeat === 'weekly'} className={`segment ${form.repeat === 'weekly' ? 'active' : ''}`} onClick={() => setForm(f => ({ ...f, repeat: 'weekly', end_date: '' }))}>Every week</button>
        </div>

        {form.repeat === 'weekly' && (
          <Field label="On these days">
            <div className="day-chips">
              {WEEKDAY_SHORT.map((d, i) => (
                <button key={d} type="button" className={`day-chip ${form.weekdays.includes(i + 1) ? 'active' : ''}`} aria-pressed={form.weekdays.includes(i + 1)} onClick={() => toggleDay(i + 1)}>{d}</button>
              ))}
            </div>
          </Field>
        )}

        <div className="form-grid">
          <Field label={form.repeat === 'weekly' ? 'Starting' : 'From'} htmlFor="blk-start">
            <input id="blk-start" className="input" type="date" required value={form.start_date}
              onChange={e => setForm(f => ({ ...f, start_date: e.target.value, end_date: f.repeat === 'none' && (!f.end_date || f.end_date < e.target.value) ? e.target.value : f.end_date }))} />
          </Field>
          <Field label={form.repeat === 'weekly' ? 'Until' : 'To'} optional={form.repeat === 'weekly'} htmlFor="blk-end">
            <input id="blk-end" className="input" type="date" min={form.start_date} required={form.repeat === 'none'} value={form.end_date} onChange={e => set('end_date', e.target.value)} />
          </Field>
        </div>

        <SwitchRow id="blk-allday" title="All day" checked={form.all_day} onChange={v => set('all_day', v)} />
        {!form.all_day && (
          <div className="form-grid">
            <Field label="Start time" htmlFor="blk-st"><input id="blk-st" className="input" type="time" step="900" required value={form.start_time} onChange={e => set('start_time', e.target.value)} /></Field>
            <Field label="End time" htmlFor="blk-et"><input id="blk-et" className="input" type="time" step="900" required value={form.end_time} onChange={e => set('end_time', e.target.value)} /></Field>
          </div>
        )}

        <div className="form-grid">
          {members.length > 1 && (
            <Field label="Who" htmlFor="blk-who">
              <select id="blk-who" className="select" value={form.team_member} onChange={e => set('team_member', e.target.value)}>
                <option value="">Whole shop</option>
                {members.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </Field>
          )}
          <Field label="Label" optional htmlFor="blk-note" className={members.length > 1 ? '' : 'span-2'}>
            <input id="blk-note" className="input" maxLength={120} placeholder="e.g. Lunch, Holidays" value={form.note} onChange={e => set('note', e.target.value)} />
          </Field>
        </div>
        {error && <Notice type="error">{error}</Notice>}
      </form>
    </Modal>
  );
}

// Same order and grouping as the booking page (server/serviceMenu.js)
function sortServicesForMenu(list) {
  return [...(list || [])].sort((a, b) => {
    const ao = Number.isFinite(a.sort_order) ? a.sort_order : Infinity;
    const bo = Number.isFinite(b.sort_order) ? b.sort_order : Infinity;
    return ao !== bo ? ao - bo : String(a.name || '').localeCompare(String(b.name || ''));
  });
}

function groupServicesByCategory(list) {
  const sorted = sortServicesForMenu(list);
  const categorized = sorted.some(s => (s.category || '').trim());
  const groups = [];
  const byName = {};
  for (const s of sorted) {
    const name = (s.category || '').trim() || (categorized ? 'No category' : '');
    if (!byName[name]) { byName[name] = { name, services: [] }; groups.push(byName[name]); }
    byName[name].services.push(s);
  }
  groups.sort((a, b) => (a.name === 'No category') - (b.name === 'No category'));
  return { categorized, groups };
}

// "Who does this" for one service: everyone, or chosen roles and/or people.
// value = { staff_roles: [], staff_members: [] }; both empty = everyone.
function StaffPicker({ team, value, onChange, idPrefix }) {
  const roles = uniqueLabels(team.map(m => m.role));
  const people = team.filter(m => m.name);
  if (people.length < 2) return null;
  const selRoles = value.staff_roles || [];
  const selPeople = value.staff_members || [];
  const everyone = !selRoles.length && !selPeople.length;
  const toggle = (key, list, item) => onChange({ [key]: list.includes(item) ? list.filter(x => x !== item) : [...list, item] });
  const chip = (label, on, onClick, key) => (
    <button key={key} type="button" className={`chip ${on ? 'chip--on' : ''}`} aria-pressed={on} onClick={onClick}>{label}</button>
  );
  return (
    <div className="svc-staff" role="group" aria-labelledby={`${idPrefix}-staff`}>
      <span id={`${idPrefix}-staff`} className="field-label">Who does this</span>
      <div className="chip-row">
        {chip('Everyone', everyone, () => onChange({ staff_roles: [], staff_members: [] }), 'all')}
        {roles.map(r => chip(r, selRoles.includes(r), () => toggle('staff_roles', selRoles, r), `r-${r}`))}
      </div>
      <div className="chip-row">
        {people.map(m => chip(m.name, selPeople.includes(m.name), () => toggle('staff_members', selPeople, m.name), `p-${m.name}`))}
      </div>
      <span className="field-hint">Pick roles, people, or both. The AI receptionist and booking page only offer these team members for this service.</span>
    </div>
  );
}

function staffSummary(s) {
  const parts = [...(s.staff_roles || []), ...(s.staff_members || [])];
  return parts.length ? `Done by ${parts.join(', ')}` : '';
}

const uniqueLabels = values => [...new Set(values.map(v => (v || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));

function ServicesSettings({ services, setServices, team = [] }) {
  const toast = useToast();
  const blank = { name: '', price: '', duration_minutes: '30', category: '', subcategory: '', staff_roles: [], staff_members: [] };
  const [draft, setDraft] = useState(blank);
  const [adding, setAdding] = useState(false);
  const [editId, setEditId] = useState(null);
  const [edit, setEdit] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const clean = s => ({
    name: s.name.trim(),
    price: s.price === '' ? null : Number(s.price),
    duration_minutes: s.duration_minutes === '' ? null : parseInt(s.duration_minutes, 10),
    category: (s.category || '').trim() || null,
    subcategory: (s.subcategory || '').trim() || null,
    staff_roles: s.staff_roles || [],
    staff_members: s.staff_members || [],
  });
  const { categorized, groups } = groupServicesByCategory(services);
  const categoryOptions = uniqueLabels(services.map(s => s.category));
  const subcategoryOptions = uniqueLabels(services.map(s => s.subcategory));
  const CategoryInputs = ({ value, onChange, idPrefix }) => (
    <div className="svc-cats">
      <Field label="Category" htmlFor={`${idPrefix}-cat`} hint="Groups services on your booking page, e.g. Colour">
        <input id={`${idPrefix}-cat`} className="input" list="svc-category-options" placeholder="No category" value={value.category}
          onChange={e => onChange({ category: e.target.value })} />
      </Field>
      <Field label="Sub-category" htmlFor={`${idPrefix}-sub`} hint="Optional, e.g. Women's Cut & Finish">
        <input id={`${idPrefix}-sub`} className="input" list="svc-subcategory-options" placeholder="None" value={value.subcategory}
          onChange={e => onChange({ subcategory: e.target.value })} />
      </Field>
    </div>
  );

  const add = async e => {
    e.preventDefault();
    if (!draft.name.trim()) return;
    setAdding(true);
    try {
      const d = await api('/api/services', { method: 'POST', body: JSON.stringify(clean(draft)) });
      setServices(s => [...s, d.service]);
      setDraft(blank);
      toast(`${d.service.name} added`);
    } catch (err) { toast(err.message, 'error'); }
    finally { setAdding(false); }
  };

  const saveEdit = async () => {
    if (!edit.name.trim()) { toast('Service name is required.', 'error'); return; }
    setSavingEdit(true);
    try {
      const d = await api(`/api/services/${editId}`, { method: 'PUT', body: JSON.stringify(clean(edit)) });
      setServices(s => s.map(x => x.id === editId ? d.service : x));
      setEditId(null);
      toast('Service updated');
    } catch (err) { toast(err.message, 'error'); }
    finally { setSavingEdit(false); }
  };

  const remove = async () => {
    setDeleting(true);
    try {
      await api(`/api/services/${toDelete.id}`, { method: 'DELETE' });
      setServices(s => s.filter(x => x.id !== toDelete.id));
      toast(`${toDelete.name} removed`);
      setToDelete(null);
    } catch (err) { toast(err.message, 'error'); }
    finally { setDeleting(false); }
  };

  const PriceInput = ({ value, onChange, id }) => (
    <div className="input-group">
      <span className="input-addon">$</span>
      <input id={id} className="input" type="number" min="0" step="1" inputMode="decimal" aria-label="Price" value={value} onChange={onChange} />
    </div>
  );
  const DurationInput = ({ value, onChange }) => (
    <div className="input-group input-group--suffix">
      <input className="input" type="number" min="5" step="5" inputMode="numeric" aria-label="Duration in minutes" value={value} onChange={onChange} />
      <span className="input-addon">min</span>
    </div>
  );

  return (
    <Card title="Services" description="What customers can book. Your AI receptionist quotes these prices and uses the length to fit appointments in. Categories group services on your booking page. Changes save right away." flush>
      <div className="list-rows">
        <div className="list-row list-head svc-grid"><span>Service</span><span>Price</span><span>Length</span><span></span></div>
        {services.length === 0 && <div className="list-empty">No services yet. Add your first one below.</div>}
        {groups.map(g => (
          <React.Fragment key={g.name || 'all'}>
            {categorized && (
              <div className="list-row svc-group">
                <span className="svc-group-name">{g.name}</span>
                <span className="svc-group-count">{g.services.length} {g.services.length === 1 ? 'service' : 'services'}</span>
              </div>
            )}
        {g.services.map(s => editId === s.id ? (
          <div key={s.id} className="list-row svc-grid">
            <input className="input svc-name" aria-label="Service name" value={edit.name} onChange={e => setEdit(x => ({ ...x, name: e.target.value }))} autoFocus />
            {PriceInput({ value: edit.price, onChange: e => setEdit(x => ({ ...x, price: e.target.value })) })}
            {DurationInput({ value: edit.duration_minutes, onChange: e => setEdit(x => ({ ...x, duration_minutes: e.target.value })) })}
            <div className="list-actions">
              <button className="btn btn--primary btn--sm" onClick={saveEdit} disabled={savingEdit}>{savingEdit ? '…' : 'Save'}</button>
              <button className="btn btn--ghost btn--sm btn--icon" aria-label="Cancel editing" onClick={() => setEditId(null)}><Icon name="x" /></button>
            </div>
            {CategoryInputs({ value: edit, onChange: patch => setEdit(x => ({ ...x, ...patch })), idPrefix: `svc-edit-${s.id}` })}
            <StaffPicker team={team} value={edit} onChange={patch => setEdit(x => ({ ...x, ...patch }))} idPrefix={`svc-edit-${s.id}`} />
          </div>
        ) : (
          <div key={s.id} className="list-row svc-grid">
            <div className="svc-name">
              <div className="cell-name">{s.name}</div>
              {(s.subcategory || s.description || staffSummary(s)) && <div className="cell-sub">{[s.subcategory, staffSummary(s), s.description].filter(Boolean).join(' · ')}</div>}
            </div>
            <span className="num">{s.price != null && s.price !== '' ? fmtMoney(s.price, Number(s.price) % 1 ? 2 : 0) : <span className="muted">-</span>}</span>
            <span className="num">{s.duration_minutes ? `${s.duration_minutes} min` : <span className="muted">-</span>}</span>
            <div className="list-actions">
              <button className="btn btn--ghost btn--sm btn--icon" title="Edit" aria-label={`Edit ${s.name}`}
                onClick={() => { setEditId(s.id); setEdit({ name: s.name || '', price: s.price ?? '', duration_minutes: s.duration_minutes ?? '', category: s.category || '', subcategory: s.subcategory || '', staff_roles: s.staff_roles || [], staff_members: s.staff_members || [] }); }}>
                <Icon name="edit" />
              </button>
              <button className="btn btn--ghost btn--sm btn--icon" title="Remove" aria-label={`Remove ${s.name}`} onClick={() => setToDelete(s)}>
                <Icon name="trash" />
              </button>
            </div>
          </div>
        ))}
          </React.Fragment>
        ))}
        <form className="list-row list-row--add svc-grid" onSubmit={add}>
          <input className="input svc-name" placeholder="New service, e.g. Skin fade" aria-label="New service name" value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} />
          {PriceInput({ value: draft.price, onChange: e => setDraft(d => ({ ...d, price: e.target.value })) })}
          {DurationInput({ value: draft.duration_minutes, onChange: e => setDraft(d => ({ ...d, duration_minutes: e.target.value })) })}
          <div className="list-actions">
            <button type="submit" className="btn btn--primary btn--sm" disabled={adding || !draft.name.trim()}><Icon name="plus" />{adding ? 'Adding…' : 'Add'}</button>
          </div>
          {CategoryInputs({ value: draft, onChange: patch => setDraft(d => ({ ...d, ...patch })), idPrefix: 'svc-new' })}
          <StaffPicker team={team} value={draft} onChange={patch => setDraft(d => ({ ...d, ...patch }))} idPrefix="svc-new" />
        </form>
      </div>
      <datalist id="svc-category-options">{categoryOptions.map(c => <option key={c} value={c} />)}</datalist>
      <datalist id="svc-subcategory-options">{subcategoryOptions.map(c => <option key={c} value={c} />)}</datalist>
      {toDelete && (
        <ConfirmDialog title={`Remove ${toDelete.name}?`} confirmLabel="Remove service" busy={deleting}
          onCancel={() => setToDelete(null)} onConfirm={remove}>
          Customers won't be able to book this service anymore. Existing bookings aren't affected.
        </ConfirmDialog>
      )}
    </Card>
  );
}

function TeamSettings({ business, onSaved, go }) {
  const words = teamWords(business.business_type);
  const plan = business.plan || 'solo';
  const max = teamLimit(plan);
  const [team, setTeam] = useState(() => normalizeTeam(business.team_members || business.barbers));
  const [newName, setNewName] = useState('');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useStatus();
  const [dirty, markSaved] = useDirty(team);
  const atLimit = team.length >= max;
  // Dashboard sign-ins for team members (Starter and Pro)
  const [logins, setLogins] = useState(null); // { logins: [...], allowed }
  const [loginFor, setLoginFor] = useState(null); // team member whose sign-in dialog is open
  const loadLogins = useCallback(() => api('/api/team/logins').then(setLogins).catch(() => setLogins({ logins: [], allowed: false })), []);
  useEffect(() => { loadLogins(); }, [loadLogins]);
  const savedNames = normalizeTeam(business.team_members || business.barbers).map(m => m.name);
  const loginOf = name => (logins?.logins || []).find(l => l.member_name.toLowerCase() === String(name).toLowerCase());

  const update = (i, field, value) => setTeam(t => t.map((m, j) => j === i ? { ...m, [field]: value } : m));
  const add = e => {
    e.preventDefault();
    const name = newName.trim();
    if (!name || atLimit) return;
    setTeam(t => [...t, { name, role: '', calendarId: '' }]);
    setNewName('');
  };

  const save = async () => {
    setSaving(true); setStatus(null);
    try {
      await api('/api/business', { method: 'PUT', body: JSON.stringify({ team_members: team }) });
      markSaved(team);
      onSaved({ team_members: team, barbers: team });
      setStatus('success', 'Team saved');
      loadLogins(); // sign-ins of people taken off the team are removed
    } catch (err) {
      setStatus('error', err.message);
    } finally { setSaving(false); }
  };

  return (
    <Card title="Team" description={`Callers can ask for a specific ${words.one} by name. Add a Google Calendar to book straight into someone's calendar. Give someone a sign-in to let them see bookings, walk-ins and clients.`}
      flush footer={<SaveFooter saving={saving} status={status} dirty={dirty} onSave={save} label="Save team" />}>
      <div className="list-rows">
        <div className="list-row list-head team-grid"><span>Name</span><span>Role</span><span>Google Calendar</span><span>Dashboard sign-in</span><span></span></div>
        {team.length === 0 && <div className="list-empty">No {words.many} added yet.</div>}
        {team.map((m, i) => (
          <div key={i} className="list-row team-grid">
            <div className="row" style={{ gap: 8, flexWrap: 'nowrap', minWidth: 0 }}>
              <span className="avatar" style={{ width: 30, height: 30, fontSize: 12 }} aria-hidden="true">{initials(m.name)}</span>
              <span className="cell-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.name}</span>
              {i === 0 && <span className="badge badge--blue">You</span>}
            </div>
            <select className="select" aria-label={`Role for ${m.name}`} value={m.role || ''} onChange={e => update(i, 'role', e.target.value)}>
              <option value="">No role</option>
              {[...new Set([...words.roles, m.role].filter(Boolean))].map(r => <option key={r} value={r}>{r}</option>)}
            </select>
            <input className="input team-cal" type="email" placeholder="name@gmail.com (optional)" aria-label={`Google Calendar for ${m.name}`}
              value={m.calendarId || ''} onChange={e => update(i, 'calendarId', e.target.value)} />
            <div className="team-login">
              {i === 0 ? <span className="muted">Your own account</span>
                : !logins ? <span className="muted">…</span>
                : !logins.allowed ? <span className="muted">Starter and Pro</span>
                : !savedNames.includes(m.name) ? <span className="muted">Save the team first</span>
                : loginOf(m.name) ? (
                  <button type="button" className="team-login-on" onClick={() => setLoginFor(m)} aria-label={`Change sign-in for ${m.name}`}>
                    <span className="team-login-email">{loginOf(m.name).email}</span>
                    {!loginOf(m.name).has_password && <span className="badge badge--amber">Invite sent</span>}
                    <span className="team-login-edit"><Icon name="edit" />Change</span>
                  </button>
                ) : (
                  <button type="button" className="btn btn--secondary btn--sm" onClick={() => setLoginFor(m)}>
                    <Icon name="plus" />Give sign-in
                  </button>
                )}
            </div>
            <div className="list-actions">
              {i !== 0 && (
                <button className="btn btn--ghost btn--sm btn--icon" title="Remove" aria-label={`Remove ${m.name}`} onClick={() => setTeam(t => t.filter((_, j) => j !== i))}>
                  <Icon name="trash" />
                </button>
              )}
            </div>
          </div>
        ))}
        {atLimit ? (
          plan !== 'pro' && (
            <div className="list-row list-row--add" style={{ display: 'block' }}>
              <Notice>
                Your {PLAN_LABELS[plan]} plan includes {max} {max === 1 ? words.one : words.many}.{' '}
                <button className="btn-link" onClick={() => go('billing')}>Upgrade to {plan === 'solo' ? 'Starter' : 'Pro'}</button> to add more.
              </Notice>
            </div>
          )
        ) : (
          <form className="list-row list-row--add team-grid" onSubmit={add}>
            <input className="input team-add-name" placeholder={`Add a ${words.one} by name`} aria-label={`New ${words.one} name`} value={newName} onChange={e => setNewName(e.target.value)} />
            <span></span><span className="team-add-gap"></span>
            <div className="list-actions">
              <button type="submit" className="btn btn--secondary btn--sm" disabled={!newName.trim()}><Icon name="plus" />Add</button>
            </div>
          </form>
        )}
      </div>
      {loginFor && <TeamLoginDialog member={loginFor} login={loginOf(loginFor.name)} onClose={() => setLoginFor(null)} onChanged={loadLogins} />}
    </Card>
  );
}

// Give a team member a dashboard sign-in, or change / remove it. New sign-ins default
// to an email invite (they set their own password); the owner can set one instead.
function TeamLoginDialog({ member, login, onClose, onChanged }) {
  const toast = useToast();
  const guess = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(member.calendarId || '') ? member.calendarId : '';
  const [email, setEmail] = useState(login?.email || guess);
  const [how, setHow] = useState('invite'); // new sign-in: 'invite' | 'password'
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const first = member.name.split(/\s+/)[0];
  const inviting = !login && how === 'invite';

  const save = async e => {
    e && e.preventDefault();
    setError(''); setBusy(true);
    try {
      const body = { memberName: member.name, email, password: inviting ? '' : password, invite: inviting };
      const d = await api('/api/team/logins', { method: 'PUT', body: JSON.stringify(body) });
      if (d.inviteError) toast(d.inviteError, 'error');
      else toast(d.inviteSent ? `Invite sent to ${d.login.email}` : login ? `Sign-in updated for ${member.name}` : `${member.name} can now sign in`);
      onChanged(); onClose();
    } catch (err) { setError(err.message); setBusy(false); }
  };
  const resend = async () => {
    setError(''); setBusy(true);
    try {
      const d = await api(`/api/team/logins/${login.id}/invite`, { method: 'POST' });
      toast(`Invite sent to ${d.login.email}`);
      onChanged(); onClose();
    } catch (err) { setError(err.message); setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api(`/api/team/logins/${login.id}`, { method: 'DELETE' });
      toast(`${member.name} can no longer sign in`);
      onChanged(); onClose();
    } catch (err) { setError(err.message); setBusy(false); setConfirmRemove(false); }
  };

  if (confirmRemove) {
    return (
      <ConfirmDialog title={`Remove ${member.name}'s sign-in?`} confirmLabel="Remove sign-in" busy={busy}
        onCancel={() => setConfirmRemove(false)} onConfirm={remove}>
        <p>They're signed out right away and can't sign in again until you give them a new sign-in. Their bookings stay as they are.</p>
      </ConfirmDialog>
    );
  }

  const status = !login ? null
    : !login.has_password ? `Invite sent${login.invite_sent_at ? ` ${fmtSentAt(login.invite_sent_at)}` : ''}. ${first} hasn't set a password yet.`
    : login.last_login_at ? `Last signed in ${fmtSentAt(login.last_login_at)}.`
    : `${first} hasn't signed in yet.`;

  return (
    <Modal title={login ? `${member.name}'s sign-in` : `Give ${member.name} a sign-in`} onClose={onClose} actions={<>
      {login && <button type="button" className="btn btn--danger-outline team-login-remove" onClick={() => setConfirmRemove(true)} disabled={busy}>Remove sign-in</button>}
      <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="submit" form="team-login-form" className="btn btn--primary" disabled={busy}>
        {busy ? 'Saving…' : login ? 'Save' : inviting ? 'Send invite' : 'Give sign-in'}
      </button>
    </>}>
      <p>{member.name} will see the whole shop's bookings, walk-ins and clients. They can add, cancel and reassign bookings and mark them completed or no-show. They can't change settings or billing.</p>
      <form id="team-login-form" className="stack team-login-form" style={{ gap: 14 }} onSubmit={save}>
        <Field label="Email (their username)" htmlFor="tl-email">
          <input id="tl-email" className="input" type="email" autoComplete="off" required value={email} onChange={e => setEmail(e.target.value)} />
        </Field>
        {!login && (
          <fieldset className="team-login-how">
            <legend className="field-label">Password</legend>
            <label className="radio-row">
              <input type="radio" name="tl-how" value="invite" checked={how === 'invite'} onChange={() => setHow('invite')} />
              <span><strong>Email {first} an invite</strong><span className="muted"> They choose their own password. The link works for 7 days.</span></span>
            </label>
            <label className="radio-row">
              <input type="radio" name="tl-how" value="password" checked={how === 'password'} onChange={() => setHow('password')} />
              <span><strong>Set a password myself</strong><span className="muted"> For when you can tell them in person. No email is sent.</span></span>
            </label>
          </fieldset>
        )}
        {!inviting && (
          <Field label={login ? 'New password' : 'Password'} optional={!!login} htmlFor="tl-pw"
            hint={login ? 'Leave blank to keep their current password. A new password signs them out.' : '8 or more characters with a capital letter, a number and a special character.'}>
            <div className="input-with-button">
              <input id="tl-pw" className="input" type={show ? 'text' : 'password'} autoComplete="new-password" required={!login}
                value={password} onChange={e => setPassword(e.target.value)} />
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setShow(v => !v)} aria-pressed={show}>{show ? 'Hide' : 'Show'}</button>
            </div>
          </Field>
        )}
        {login && (
          <div className="team-login-invite">
            <p className="muted">{status} {login.has_password
              ? `An invite email gives them the sign-in link, what they can do, and a link to set their own password.`
              : `Send it again if they can't find it, or if the link expired.`}</p>
            <button type="button" className="btn btn--secondary btn--sm" onClick={resend} disabled={busy || email !== login.email}>
              <Icon name="mail" />{login.invite_sent_at ? 'Send invite again' : 'Send invite email'}
            </button>
            {email !== login.email && <p className="muted team-login-note">Save the new email first.</p>}
          </div>
        )}
        {!login && how === 'password' && <p className="muted team-login-note">Share these with {first} yourself. They sign in at the usual Bimbly sign-in page. You can email them an invite later.</p>}
        {error && <Notice type="error">{error}</Notice>}
      </form>
    </Modal>
  );
}

// "on Nov 30" / "today at 1:34 PM" for sign-in status lines
function fmtSentAt(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `today at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  return `on ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

function BookingPageSettings({ business, onSaved, go }) {
  const toast = useToast();
  const [slug, setSlug] = useState(business.booking_slug || '');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useStatus();
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);
  const plan = business.plan || 'solo';
  // Server tells us the customer-facing address (book.bimblyai.com/ once BOOKING_URL is set)
  const linkPrefix = business.booking_link_prefix || `${window.location.origin}/book/`;
  const url = business.booking_slug ? `${linkPrefix}${business.booking_slug}` : '';
  const prefix = linkPrefix.replace(/^https?:\/\//, '');

  const saveSlug = async () => {
    const value = slug.trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(value)) { setStatus('error', 'Use lowercase letters, numbers and hyphens only.'); return; }
    setSaving(true); setStatus(null);
    try {
      const d = await api('/api/business/slug', { method: 'PUT', body: JSON.stringify({ slug: value }) });
      setSlug(d.business.booking_slug);
      onSaved({ booking_slug: d.business.booking_slug });
      setStatus('success', 'Saved');
    } catch (err) {
      setStatus('error', err.message);
    } finally { setSaving(false); }
  };

  const upload = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast('That file is over 2 MB. Try a smaller image.', 'error'); return; }
    setUploading(true);
    try {
      const form = new FormData();
      form.append('logo', file);
      const d = await api('/api/business/logo', { method: 'POST', body: form });
      onSaved({ logo_url: d.logo_url });
      toast('Logo uploaded');
    } catch (err) { toast(err.message, 'error'); }
    finally { setUploading(false); }
  };

  const removeLogo = async () => {
    setUploading(true);
    try {
      await api('/api/business/logo', { method: 'DELETE' });
      onSaved({ logo_url: null });
      toast('Logo removed');
    } catch (err) { toast(err.message, 'error'); }
    finally { setUploading(false); }
  };

  return (
    <>
      <Card title="Online booking page" description="Customers can book themselves at this link. Add it to your Instagram bio and Google listing."
        footer={<SaveFooter saving={saving} status={status} dirty={slug !== (business.booking_slug || '')} onSave={saveSlug} label="Save address" disabled={!slug.trim()} />}>
        <div className="stack">
          {url ? (
            <div className="link-box">
              <span className="link-box-url">{url}</span>
              <CopyButton text={url} label="Copy link" />
              <a className="btn btn--secondary btn--sm" href={url} target="_blank" rel="noopener noreferrer"><Icon name="external" />Open</a>
            </div>
          ) : (
            <Notice>Pick a page address below to turn on your booking page.</Notice>
          )}
          <Field label="Page address" htmlFor="slug" hint="Lowercase letters, numbers and hyphens only.">
            <div className="input-group">
              <span className="input-addon">{prefix}</span>
              <input id="slug" className="input" value={slug} placeholder="sams-barbershop"
                onChange={e => setSlug(e.target.value.toLowerCase().replace(/\s+/g, '-'))} />
            </div>
          </Field>
        </div>
      </Card>

      <Card title="Logo" description="Shown at the top of your booking page.">
        {plan === 'solo' ? (
          <Notice>
            Logo upload is included with Starter and Pro. <button className="btn-link" onClick={() => go('billing')}>See plans</button>
          </Notice>
        ) : (
          <div className="logo-row">
            <div className="logo-preview">
              {business.logo_url ? <img src={business.logo_url} alt="Your logo" /> : 'No logo yet'}
            </div>
            <div className="stack" style={{ gap: 10 }}>
              <div className="row">
                <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="sr-only" onChange={upload} tabIndex={-1} />
                <button className="btn btn--secondary" onClick={() => fileRef.current.click()} disabled={uploading}>
                  <Icon name="upload" />{uploading ? 'Working…' : business.logo_url ? 'Replace logo' : 'Upload logo'}
                </button>
                {business.logo_url && (
                  <button className="btn btn--danger-outline" onClick={removeLogo} disabled={uploading}><Icon name="trash" />Remove</button>
                )}
              </div>
              <p className="field-hint">PNG or JPG, up to 2 MB.</p>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}

// Settings → Payments (only shops with payments_mode set). Money goes to the shop's own
// Stripe account (Stripe Connect, direct charges): Stripe takes its fee and pays the bank.
function PaymentsSettings({ business, onSaved }) {
  const toast = useToast();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);

  const load = useCallback(() => {
    setError('');
    return api('/api/payments/status')
      .then(d => {
        setInfo(d);
        const ready = d.status === 'active';
        onSaved({ payments_ready: ready, deposits_active: ready && !!business.deposit_enabled, stripe_connect_status: d.status });
      })
      .catch(err => setError(err.message));
  }, []);

  useEffect(() => {
    // Back from Stripe's setup pages: ?stripe=return (finished or saved) / refresh (link expired)
    const q = new URLSearchParams(window.location.search);
    const back = q.get('stripe');
    if (back) {
      q.delete('stripe');
      const rest = q.toString();
      window.history.replaceState(null, '', window.location.pathname + (rest ? '?' + rest : '') + window.location.hash);
    }
    load().then(() => { if (back === 'refresh') openStripe('connect'); });
  }, [load]);

  async function openStripe(kind) {
    setOpening(true);
    try {
      const d = await api(kind === 'connect' ? '/api/payments/connect' : '/api/payments/stripe-dashboard', { method: 'POST' });
      if (kind === 'connect') window.location.href = d.url;
      else { window.open(d.url, '_blank', 'noopener'); setOpening(false); }
      // The Stripe Dashboard uses the Stripe login made during setup
    } catch (err) {
      toast(err.message, 'error');
      setOpening(false);
    }
  }

  if (error) return <Notice type="error">{error}</Notice>;
  if (!info) return <Spinner />;
  const ready = info.status === 'active';
  const statusText = {
    null: 'Not set up yet',
    pending: 'Setup not finished',
    review: 'Stripe is checking your details',
    active: 'Ready to take payments',
  }[info.status ?? 'null'];

  return (
    <>
      {info.test_mode && <Notice type="info">Test mode: payments use Stripe's sandbox, so no real money moves. Pay with card 4242 4242 4242 4242, any future date and any CVC.</Notice>}
      <Card title="Stripe account" badge={<span className={`badge ${ready ? 'badge--green' : 'badge--amber'}`}>{statusText}</span>}
        description="Customers' payments go straight to your bank account through Stripe. Stripe takes its fee (about 2.9% + 30¢ per card payment) before paying you, and keeps it if you refund. Bimbly never holds your money.">
        <div className="stack">
          {!ready && (
            <p className="muted">{info.status
              ? (info.status === 'review' ? "You've sent your details. Stripe usually checks them within a day or two; this page updates when they're done." : 'Finish the Stripe form to start taking payments. It takes about 5 minutes.')
              : "Stripe asks for your business details, ID and the bank account you want paid into. It takes about 5 minutes."}</p>
          )}
          <div className="row">
            {!ready && <button className="btn btn--primary" disabled={opening} onClick={() => openStripe('connect')}>{info.status ? 'Continue Stripe setup' : 'Set up payments with Stripe'}</button>}
            {info.status && info.status !== 'pending' && <button className="btn btn--secondary" disabled={opening} onClick={() => openStripe('dashboard')}>Open your Stripe Dashboard</button>}
            {info.status && <button className="btn btn--ghost" onClick={load}>Refresh</button>}
          </div>
        </div>
      </Card>
      <OnlinePaymentSettings business={business} info={info} ready={ready} onSaved={onSaved} />
      <DepositSettings business={business} ready={ready} onSaved={onSaved} />
    </>
  );
}

function OnlinePaymentSettings({ business, info, ready, onSaved }) {
  const [form, setForm] = useState({ mode: business.online_payment || 'off', tax: business.collect_sales_tax !== false });
  const mode = form.mode;
  const setMode = m => setForm(f => ({ ...f, mode: m }));
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useStatus();
  const [dirty, markSaved] = useDirty(form);
  const taxNames = (info && info.tax_rates || []).join(' + ');
  const save = async () => {
    setSaving(true); setStatus(null);
    try {
      await api('/api/business', { method: 'PUT', body: JSON.stringify({ online_payment: form.mode, collect_sales_tax: form.tax }) });
      markSaved(form);
      onSaved({ online_payment: form.mode, collect_sales_tax: form.tax });
      setStatus('success', 'Saved');
    } catch (err) {
      setStatus('error', err.message);
    } finally { setSaving(false); }
  };
  const opts = [
    ['off', 'Pay at the shop only', 'Customers pay in person, as now.'],
    ['optional', 'Let customers choose', 'The booking page offers "Pay now" or "Pay at the shop".'],
    ['required', 'Pay online to book', "Customers pay when they book. If they don't pay within 30 minutes, the time is released."],
  ];
  return (
    <Card title="Online payments on your booking page" description="Customers pay the prices on your service menu. Services with no price are always paid at the shop. Bookings by phone are paid at the shop."
      footer={<SaveFooter saving={saving} status={status} dirty={dirty} onSave={save} />}>
      <fieldset className="stack" style={{ gap: 8 }} disabled={!ready}>
        <legend className="sr-only">How customers pay</legend>
        {opts.map(([v, t, d]) => (
          <label key={v} className="radio-row">
            <input type="radio" name="online-pay" value={v} checked={mode === v} onChange={() => setMode(v)} />
            <span><strong>{t}</strong><span className="muted"> {d}</span></span>
          </label>
        ))}
        {!ready && <p className="muted">Set up your Stripe account first.</p>}
        {taxNames && (
          <SwitchRow id="sales-tax" title={`Add sales tax (${taxNames})`}
            description={`Added on top of your menu prices for online payments, based on your province (${info.province}). Turn this off if you aren't registered for GST/HST, for example as a small supplier earning under $30,000 a year.`}
            checked={form.tax} disabled={!ready} onChange={v => setForm(f => ({ ...f, tax: v }))} />
        )}
      </fieldset>
    </Card>
  );
}

function DepositSettings({ business, ready = true, onSaved }) {
  const [form, setForm] = useState({
    enabled: !!business.deposit_enabled,
    amount: business.deposit_amount != null ? String(business.deposit_amount / 100) : '25',
  });
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useStatus();
  const [dirty, markSaved] = useDirty(form);

  const save = async () => {
    const dollars = parseFloat(form.amount);
    if (form.enabled && !(dollars >= 1)) { setStatus('error', 'Enter a deposit of at least $1.'); return; }
    setSaving(true); setStatus(null);
    const cents = Math.round((dollars || 0) * 100);
    try {
      await api('/api/business', { method: 'PUT', body: JSON.stringify({ deposit_enabled: form.enabled, deposit_amount: cents }) });
      markSaved(form);
      onSaved({ deposit_enabled: form.enabled, deposit_amount: cents });
      setStatus('success', 'Saved');
    } catch (err) {
      setStatus('error', err.message);
    } finally { setSaving(false); }
  };

  return (
    <Card title="No-show deposits" description="Hold a card deposit when someone books. If they don't show, you can charge it from the Bookings page."
      footer={<SaveFooter saving={saving} status={status} dirty={dirty} onSave={save} />}>
      <div className="stack">
        {!ready && <p className="muted">Deposits are charged to the customer's card and paid into your bank through Stripe, so set up your Stripe account first.</p>}
        <SwitchRow id="deposit-on" title="Require a deposit to book" description="Customers get a secure link by text to hold their spot. Customers who pay online in full don't need one."
          checked={form.enabled && ready} disabled={!ready} onChange={v => setForm(f => ({ ...f, enabled: v }))} />
        {form.enabled && (
          <Field label="Deposit amount" htmlFor="deposit-amt" hint="Charged only if the customer doesn't show up.">
            <div className="input-group" style={{ maxWidth: 200 }}>
              <span className="input-addon">CA$</span>
              <input id="deposit-amt" className="input" type="number" min="1" step="1" inputMode="decimal" value={form.amount}
                onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} />
            </div>
          </Field>
        )}
      </div>
    </Card>
  );
}

function WalkInSettings({ business, onSaved }) {
  const [form, setForm] = useState({
    enabled: !!business.queue_enabled,
    timeout: String(business.queue_notify_timeout ?? 10),
  });
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useStatus();
  const [dirty, markSaved] = useDirty(form);
  const [qrUrl, setQrUrl] = useState(null);

  useEffect(() => {
    if (!business.queue_enabled) return;
    let url;
    apiFetch('/api/queue/qr')
      .then(r => r.ok ? r.blob() : Promise.reject())
      .then(blob => { url = URL.createObjectURL(blob); setQrUrl(url); })
      .catch(() => {});
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [business.queue_enabled]);

  const save = async () => {
    const timeout = parseInt(form.timeout, 10);
    if (form.enabled && !(timeout >= 1 && timeout <= 60)) { setStatus('error', 'Enter a time between 1 and 60 minutes.'); return; }
    setSaving(true); setStatus(null);
    try {
      const patch = { queue_enabled: form.enabled, queue_notify_timeout: timeout || 10 };
      await api('/api/business', { method: 'PUT', body: JSON.stringify(patch) });
      markSaved(form);
      onSaved(patch);
      setStatus('success', 'Saved');
    } catch (err) {
      setStatus('error', err.message);
    } finally { setSaving(false); }
  };

  return (
    <Card title="Walk-in queue" description="Walk-ins scan a QR code to join the line. Bimbly texts them when it's their turn."
      footer={<SaveFooter saving={saving} status={status} dirty={dirty} onSave={save} />}>
      <div className="stack">
        <SwitchRow id="queue-on" title="Turn on walk-in check-in" description="Shows the line on your Walk-ins page."
          checked={form.enabled} onChange={v => setForm(f => ({ ...f, enabled: v }))} />
        {form.enabled && (
          <>
            <Field label="Hold their spot for" htmlFor="queue-timeout" hint="After we text them, they're marked as a no-show if they don't arrive in this time.">
              <div className="input-group input-group--suffix" style={{ maxWidth: 200 }}>
                <input id="queue-timeout" className="input" type="number" min="1" max="60" step="1" value={form.timeout}
                  onChange={e => setForm(f => ({ ...f, timeout: e.target.value }))} />
                <span className="input-addon">minutes</span>
              </div>
            </Field>
            <Field label="Check-in QR code">
              {business.queue_enabled ? (
                <div className="qr-row">
                  {qrUrl ? <img className="qr-img" src={qrUrl} alt="Walk-in check-in QR code" /> : <div className="qr-img" style={{ display: 'grid', placeItems: 'center' }}><div className="spinner"></div></div>}
                  <div className="stack" style={{ gap: 10, maxWidth: 280 }}>
                    <p className="muted">Print it and put it by the door or at the front desk.</p>
                    {qrUrl && <a className="btn btn--secondary" href={qrUrl} download="bimbly-walk-in-qr.png" style={{ alignSelf: 'flex-start' }}><Icon name="download" />Download QR code</a>}
                  </div>
                </div>
              ) : (
                <p className="field-hint">Save to get your QR code.</p>
              )}
            </Field>
          </>
        )}
      </div>
    </Card>
  );
}

function AccountSettings({ business, onSaved, go }) {
  const toast = useToast();
  const [recording, setRecording] = useState(!!business.call_recording_enabled);
  const [recSaving, setRecSaving] = useState(false);
  const [exporting, setExporting] = useState('');
  const plan = business.plan || 'solo';

  const toggleRecording = async enabled => {
    setRecording(enabled);
    setRecSaving(true);
    try {
      await api('/api/business/recording', { method: 'PUT', body: JSON.stringify({ enabled }) });
      onSaved({ call_recording_enabled: enabled });
      toast(enabled ? 'Call recording turned on' : 'Call recording turned off');
    } catch (err) {
      setRecording(!enabled);
      toast(err.message, 'error');
    } finally { setRecSaving(false); }
  };

  const exportCsv = async kind => {
    setExporting(kind);
    try { await downloadFile(`/api/export/${kind}`, `${kind}.csv`); }
    catch (err) { toast(err.message, 'error'); }
    finally { setExporting(''); }
  };

  return (
    <>
      <Card title="Call recording" description="This setting saves as soon as you change it.">
        <SwitchRow id="rec-on" title="Record calls" description="Recordings help you check how calls went. Callers are told the call may be recorded."
          checked={recording} disabled={recSaving} onChange={toggleRecording} />
      </Card>

      <Card title="Export your data" description="Download a spreadsheet (CSV) of your bookings or clients.">
        {plan === 'solo' ? (
          <Notice>Exports are included with Starter and Pro. <button className="btn-link" onClick={() => go('billing')}>See plans</button></Notice>
        ) : (
          <div className="row">
            <button className="btn btn--secondary" onClick={() => exportCsv('bookings')} disabled={!!exporting}>
              <Icon name="download" />{exporting === 'bookings' ? 'Preparing…' : 'Export bookings'}
            </button>
            <button className="btn btn--secondary" onClick={() => exportCsv('clients')} disabled={!!exporting}>
              <Icon name="download" />{exporting === 'clients' ? 'Preparing…' : 'Export clients'}
            </button>
          </div>
        )}
      </Card>

      {business.account_locked ? (
        <Card title="Password" description={<>Signed in as <strong>{business.email}</strong>.</>}>
          <Notice>This is a demo account, so its email and password can't be changed.</Notice>
        </Card>
      ) : (
        <ChangePasswordCard email={business.email} />
      )}
    </>
  );
}

function ChangePasswordCard({ email }) {
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useStatus();
  const set = key => e => setForm(f => ({ ...f, [key]: e.target.value }));

  async function handleSubmit(e) {
    e.preventDefault();
    setStatus(null);
    const p = form.newPassword;
    const missing = [
      p.length < 8 && 'at least 8 characters',
      !/[A-Z]/.test(p) && 'a capital letter',
      !/[0-9]/.test(p) && 'a number',
      !/[^A-Za-z0-9\s]/.test(p) && 'a special character',
    ].filter(Boolean);
    if (missing.length) { setStatus('error', 'New password needs ' + missing.join(', ') + '.'); return; }
    if (p !== form.confirmPassword) { setStatus('error', "The new passwords don't match."); return; }

    setSaving(true);
    try {
      await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify(form) });
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setStatus('success', 'Password updated');
    } catch (err) {
      setStatus('error', err.message);
    } finally { setSaving(false); }
  }

  return (
    <form onSubmit={handleSubmit}>
      <Card title="Password" description={<>Signed in as <strong>{email}</strong>. If you signed up with Google, <a href="/auth/forgot-password-page">set a password first</a>.</>}
        footer={<>
          <SaveStatus status={status} />
          <button type="submit" className="btn btn--primary" disabled={saving}>{saving ? 'Saving…' : 'Update password'}</button>
        </>}>
        <input type="email" autoComplete="username" value={email || ''} readOnly hidden />
        <div className="form-grid">
          <Field label="Current password" htmlFor="pw-current" className="span-2 half">
            <input id="pw-current" className="input" type="password" required autoComplete="current-password" value={form.currentPassword} onChange={set('currentPassword')} />
          </Field>
          <Field label="New password" htmlFor="pw-new" hint="8+ characters, with a capital letter, a number and a symbol.">
            <input id="pw-new" className="input" type="password" required autoComplete="new-password" value={form.newPassword} onChange={set('newPassword')} />
          </Field>
          <Field label="Confirm new password" htmlFor="pw-confirm">
            <input id="pw-confirm" className="input" type="password" required autoComplete="new-password" value={form.confirmPassword} onChange={set('confirmPassword')} />
          </Field>
        </div>
      </Card>
    </form>
  );
}

// ── Billing ───────────────────────────────────────────────────────────────────
const STATUS_INFO = {
  trial:      { tone: 'blue',  label: 'Free trial' },
  trialing:   { tone: 'blue',  label: 'Free trial' },
  active:     { tone: 'green', label: 'Active' },
  cancelling: { tone: 'amber', label: 'Ends soon' },
  cancelled:  { tone: '',      label: 'Cancelled' },
  canceled:   { tone: '',      label: 'Cancelled' },
  past_due:   { tone: 'red',   label: 'Payment due' },
  pending:    { tone: '',      label: 'Pending' },
};

// Same plans and wording as bimblyai.com/#pricing
function BillingPage({ business, onBusinessUpdated, go }) {
  const toast = useToast();
  const [billing, setBilling] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCancel, setShowCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [target, setTarget] = useState(null);
  const [changing, setChanging] = useState(false);

  useEffect(() => {
    api('/api/billing')
      .then(setBilling)
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const cancelSub = async () => {
    setCancelling(true);
    try {
      await api('/api/billing/cancel', { method: 'POST' });
      setBilling(b => ({ ...b, subscription_status: 'cancelling', cancel_at_period_end: true }));
      setShowCancel(false);
      toast('Your subscription will end at the close of this billing period');
    } catch (err) {
      toast(err.message, 'error');
    } finally { setCancelling(false); }
  };

  const changePlan = async () => {
    setChanging(true);
    try {
      const d = await api('/api/billing/change-plan', { method: 'POST', body: JSON.stringify({ plan: target }) });
      onBusinessUpdated({ plan: d.plan });
      setBilling(b => ({ ...b, amount: d.amount != null ? d.amount : PLAN_INFO[d.plan].price }));
      toast(`You're now on ${PLAN_INFO[d.plan].name}`);
      setTarget(null);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      toast(err.message, 'error');
    } finally { setChanging(false); }
  };

  if (loading || !business) return <Spinner />;

  const plan = PLAN_INFO[business.plan] ? business.plan : 'solo';
  const info = PLAN_INFO[plan];
  const rawStatus = billing?.subscription_status || 'inactive';
  const status = billing?.cancel_at_period_end && !['cancelled', 'canceled'].includes(rawStatus) ? 'cancelling' : rawStatus;
  const statusInfo = STATUS_INFO[status] || { tone: '', label: capitalize(status) };
  const isTrial = status === 'trial' || status === 'trialing';
  const amount = billing?.amount != null ? Number(billing.amount) : info.price;
  const longDate = unix => unix ? new Date(unix * 1000).toLocaleDateString('en-CA', { month: 'long', day: 'numeric', year: 'numeric' }) : null;
  const periodEnd = longDate(billing?.current_period_end);
  const trialEnd = longDate(billing?.trial_end);
  const isEnded = ['cancelled', 'canceled', 'inactive'].includes(status);
  const canChange = !!business.stripe_subscription_id && !isEnded && status !== 'cancelling';
  const teamCount = normalizeTeam(business.team_members || business.barbers).length;
  const rank = p => PLAN_ORDER.indexOf(p);

  const t = target && PLAN_INFO[target];
  const isUpgrade = target && rank(target) > rank(plan);
  const overLimit = target && teamCount > teamLimit(target) ? teamCount - teamLimit(target) : 0;

  return (
    <div className="page-content page-narrow" style={{ maxWidth: 1040 }}>
      {error && <Notice type="error">{error}</Notice>}
      {status === 'past_due' && <Notice type="error">Your last payment didn't go through. Update your card to keep your receptionist answering calls. Email <a href="mailto:hello@bimblyai.com">hello@bimblyai.com</a> if you need a hand.</Notice>}

      <section className="card">
        <div className="card-head">
          <div>
            <p className="muted small" style={{ fontWeight: 700 }}>Your plan</p>
            <h2 className="plan-name">Bimbly {info.name} <span className="muted" style={{ fontWeight: 600, fontSize: 15, letterSpacing: 0 }}>· {info.who}</span></h2>
          </div>
          <span className={`badge ${statusInfo.tone ? 'badge--' + statusInfo.tone : ''}`}>{statusInfo.label}</span>
        </div>
        <div className="card-body stack" style={{ gap: 16 }}>
          <div className="plan-price">CA${amount.toFixed(0)}<span> / month{isTrial ? ' after your free trial' : ''}</span></div>
          {isTrial && trialEnd && <Notice>Your free trial ends <strong>{trialEnd}</strong>. Your card is charged after that.</Notice>}
          {status === 'cancelling' && <Notice type="warn">Your plan ends {periodEnd ? <strong>{periodEnd}</strong> : 'at the end of this billing period'}. Your receptionist answers calls until then. To keep Bimbly or change plans, email <a href="mailto:hello@bimblyai.com">hello@bimblyai.com</a>.</Notice>}
          {isEnded && <Notice type="warn">You don't have an active subscription. Email <a href="mailto:hello@bimblyai.com">hello@bimblyai.com</a> and we'll get you set up again.</Notice>}
          {!isTrial && !isEnded && status !== 'cancelling' && periodEnd && (
            <dl className="kv"><dt>Next payment</dt><dd>{periodEnd}</dd></dl>
          )}
        </div>
        {!isEnded && status !== 'cancelling' && (
          <div className="card-foot" style={{ justifyContent: 'flex-start' }}>
            <button className="btn-link btn-link--muted small" onClick={() => setShowCancel(true)}>Cancel subscription</button>
          </div>
        )}
      </section>

      <div>
        <h2 style={{ fontSize: 19, fontWeight: 800 }}>Change plan</h2>
        <p className="muted" style={{ marginTop: 4 }}>Every plan answers every call and takes every booking. Pick by team size.</p>
      </div>

      <div className="plans-grid">
        {PLAN_ORDER.map(id => {
          const p = PLAN_INFO[id];
          const current = id === plan;
          const up = rank(id) > rank(plan);
          return (
            <section key={id} className={`card plan-card ${current ? 'plan-card--current' : ''}`}>
              <div className="card-body">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <h3 className="plan-name">{p.name}</h3>
                  {current && <span className="badge badge--blue">Your plan</span>}
                </div>
                <p className="muted small" style={{ marginTop: -12 }}>{p.who}</p>
                <div className="plan-price">CA${p.price}<span> / month</span></div>
                <ul className="check-list">
                  {p.features.map(f => <li key={f}><Icon name="check" />{f}</li>)}
                </ul>
                {current ? (
                  <button className="btn btn--secondary btn--block" disabled>Current plan</button>
                ) : (
                  <button className={`btn btn--block ${up ? 'btn--primary' : 'btn--secondary'}`} disabled={!canChange} onClick={() => setTarget(id)}>
                    {up ? `Upgrade to ${p.name}` : `Switch to ${p.name}`}{up && <Icon name="arrow" />}
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>

      <Card title="Every plan includes">
        <ul className="check-list check-list--2col">
          {EVERY_PLAN.map(f => <li key={f}><Icon name="check" />{f}</li>)}
        </ul>
      </Card>

      {target && (
        <ConfirmDialog
          title={isUpgrade ? `Upgrade to ${t.name}?` : `Switch to ${t.name}?`}
          confirmLabel={isUpgrade ? `Upgrade to ${t.name}` : `Switch to ${t.name}`}
          danger={false}
          busy={changing}
          onCancel={() => setTarget(null)}
          onConfirm={changePlan}
        >
          <div className="stack" style={{ gap: 12 }}>
            <p>
              Your plan changes to <strong>{t.name}</strong> right away.{' '}
              {isTrial
                ? <>Nothing is charged during your free trial. After {trialEnd || 'it ends'}, it's <strong>CA${t.price}/month</strong>.</>
                : isUpgrade
                  ? <>The difference for the rest of this billing period is added to your next bill. After that, it's <strong>CA${t.price}/month</strong>.</>
                  : <>The unused part of your current plan becomes a credit on your next bill. After that, it's <strong>CA${t.price}/month</strong>.</>}
            </p>
            {!isUpgrade && target === 'solo' && <p>Your logo on the booking page and data downloads are part of Starter and Pro.</p>}
            {overLimit > 0 && (
              <Notice type="warn">
                You have {teamCount} team members and {t.name} includes {teamLimit(target)}. Remove {overLimit} in{' '}
                <button className="btn-link" onClick={() => { setTarget(null); go('settings', 'team'); }}>Settings, Team</button> after you switch.
              </Notice>
            )}
          </div>
        </ConfirmDialog>
      )}

      {showCancel && (
        <ConfirmDialog title="Cancel your subscription?" confirmLabel="Yes, cancel" cancelLabel="Keep my plan" busy={cancelling}
          onCancel={() => setShowCancel(false)} onConfirm={cancelSub}>
          Your service continues until <strong>{periodEnd || trialEnd || 'the end of the billing period'}</strong>. After that, your AI receptionist stops answering calls.
        </ConfirmDialog>
      )}
    </div>
  );
}

// ── Onboarding ────────────────────────────────────────────────────────────────
const SERVICE_DEFAULTS = {
  'Barbershop': [
    { name: "Men's Haircut", price: '35', duration_minutes: '30' },
    { name: 'Beard Trim',    price: '20', duration_minutes: '20' },
    { name: "Kid's Haircut", price: '25', duration_minutes: '20' },
    { name: 'Shape Up',      price: '25', duration_minutes: '20' },
  ],
  'Hair Salon': [
    { name: 'Haircut',    price: '55',  duration_minutes: '45' },
    { name: 'Blowout',    price: '45',  duration_minutes: '45' },
    { name: 'Colour',     price: '120', duration_minutes: '120' },
    { name: 'Highlights', price: '150', duration_minutes: '150' },
  ],
  'Nail Salon': [
    { name: 'Manicure',         price: '35', duration_minutes: '30' },
    { name: 'Pedicure',         price: '45', duration_minutes: '45' },
    { name: 'Gel Manicure',     price: '50', duration_minutes: '45' },
    { name: 'Acrylic Full Set', price: '65', duration_minutes: '60' },
  ],
};

const BIZ_TYPE_MAP = { 'barbershop': 'Barbershop', 'hair-salon': 'Hair Salon', 'hair salon': 'Hair Salon', 'nail-salon': 'Nail Salon', 'nail salon': 'Nail Salon' };

function OnboardingPage({ go }) {
  const [step, setStep] = useState(1);
  const [saving, setSaving] = useState(false);
  const [newBarber, setNewBarber] = useState('');
  const [bizPhone, setBizPhone] = useState(null);
  const [stepError, setStepError] = useState('');
  const [loadingData, setLoadingData] = useState(true);
  const [plan, setPlan] = useState('solo');
  const [data, setData] = useState({
    name: '', phone: '', address: '', ai_name: '',
    business_type: 'Barbershop', timezone: 'America/Toronto',
    business_hours: {}, services: SERVICE_DEFAULTS['Barbershop'], barbers: [],
  });

  const setField = (key, val) => setData(d => ({ ...d, [key]: val }));
  const steps = plan === 'solo' ? ['Business', 'Services', 'Go live'] : ['Business', 'Services', 'Team', 'Go live'];
  const last = steps.length;
  const stepName = steps[step - 1];

  useEffect(() => {
    Promise.all([api('/api/business'), api('/api/services')])
      .then(([b, s]) => {
        const biz = b.business || b;
        const svcs = s.services || [];
        const bizType = BIZ_TYPE_MAP[(biz.business_type || '').toLowerCase()] || biz.business_type || 'Barbershop';
        setPlan(biz.plan || 'solo');
        setBizPhone(biz.twilio_phone || null);
        const team = normalizeTeam(biz.team_members || biz.barbers);
        setData({
          name: biz.name || '',
          phone: biz.phone || '',
          address: biz.address || '',
          ai_name: biz.ai_name || '',
          business_type: bizType,
          timezone: biz.timezone || 'America/Toronto',
          business_hours: biz.business_hours || {},
          barbers: team.length ? team : (biz.owner_name ? [{ name: biz.owner_name, role: '', calendarId: '' }] : []),
          services: svcs.length > 0
            // Keep every field: finishing setup replaces the whole menu, so anything left out here is wiped
            ? svcs.map(x => ({
                name: x.name || '', price: x.price ?? '', duration_minutes: x.duration_minutes ?? '', description: x.description,
                category: x.category, subcategory: x.subcategory, sort_order: x.sort_order,
                staff_roles: x.staff_roles, staff_members: x.staff_members,
              }))
            : (SERVICE_DEFAULTS[bizType] || SERVICE_DEFAULTS['Barbershop']),
        });
      })
      .catch(() => {})
      .finally(() => setLoadingData(false));
  }, []);

  const changeType = type => setData(d => ({ ...d, business_type: type, services: SERVICE_DEFAULTS[type] || d.services }));

  const updateSvc = (i, key, val) => setData(d => ({ ...d, services: d.services.map((s, j) => j === i ? { ...s, [key]: val } : s) }));
  const removeSvc = i => setData(d => ({ ...d, services: d.services.filter((_, j) => j !== i) }));

  const addBarber = e => {
    e && e.preventDefault();
    if (!newBarber.trim() || data.barbers.length >= teamLimit(plan)) return;
    setData(d => ({ ...d, barbers: [...d.barbers, { name: newBarber.trim(), role: '', calendarId: '' }] }));
    setNewBarber('');
  };

  const validate = n => {
    if (steps[n - 1] === 'Business') {
      if (!data.name.trim()) return 'Enter your business name.';
      if (!data.phone.trim()) return 'Enter your shop phone number.';
    }
    if (steps[n - 1] === 'Services') {
      if (data.services.length === 0) return 'Add at least one service.';
      for (const svc of data.services) {
        if (!String(svc.name).trim()) return 'Each service needs a name.';
        if (svc.price === '' || svc.price == null) return `Add a price for ${svc.name}.`;
      }
    }
    return '';
  };

  const complete = async () => {
    setSaving(true);
    setStepError('');
    try {
      await api('/api/business', {
        method: 'PUT',
        body: JSON.stringify({
          name: data.name, phone: data.phone, address: data.address, ai_name: data.ai_name,
          business_type: data.business_type, timezone: data.timezone,
          business_hours: data.business_hours, team_members: data.barbers,
        }),
      });
      await api('/api/services/replace', { method: 'PUT', body: JSON.stringify({ services: data.services }) });
      // Everything is saved by now; this updates the AI receptionist from it
      try {
        await api('/api/onboarding/complete', { method: 'POST', body: '{}' });
      } catch (vapiErr) {
        console.warn('Receptionist update failed:', vapiErr);
        setStepError('Your details are saved, but the AI receptionist could not be updated just now. Try Finish again in a minute.');
        return;
      }
      go('home');
    } catch (err) {
      setStepError(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (loadingData) return <Spinner />;

  return (
    <div className="onboarding-wrap">
      <section className="card onboarding-card">
        <div className="card-body">
          <ol className="steps" aria-label="Setup progress" style={{ listStyle: 'none', padding: 0 }}>
            {steps.map((label, i) => {
              const n = i + 1;
              return (
                <React.Fragment key={label}>
                  {i > 0 && <li className="step-line" aria-hidden="true"></li>}
                  <li className={`step ${n === step ? 'active' : n < step ? 'done' : ''}`} aria-current={n === step ? 'step' : undefined}>
                    <span className="step-dot">{n < step ? <Icon name="check" /> : n}</span>
                    <span className="step-label">{label}</span>
                  </li>
                </React.Fragment>
              );
            })}
          </ol>

          {stepName === 'Business' && (
            <>
              <h2 className="step-title">Let's set up your receptionist</h2>
              <p className="step-sub">Tell us about your shop so your AI receptionist can answer like it works there.</p>
              <div className="form-grid">
                <Field label="Business name" htmlFor="o-name" className="span-2">
                  <input id="o-name" className="input" value={data.name} onChange={e => setField('name', e.target.value)} placeholder="Sam's Barbershop" />
                </Field>
                <Field label="Shop phone number" htmlFor="o-phone" className="span-2" hint="The number customers call now. You'll forward it to Bimbly in the last step.">
                  <input id="o-phone" className="input" type="tel" value={data.phone} onChange={e => setField('phone', e.target.value)} placeholder="416 555 0123" />
                </Field>
                <Field label="Address" optional htmlFor="o-address" className="span-2">
                  <input id="o-address" className="input" value={data.address} onChange={e => setField('address', e.target.value)} placeholder="123 Main St, Toronto, ON" />
                </Field>
                <Field label="Type of business" htmlFor="o-type">
                  <select id="o-type" className="select" value={data.business_type} onChange={e => changeType(e.target.value)}>
                    <option value="Barbershop">Barbershop</option>
                    <option value="Hair Salon">Hair salon</option>
                    <option value="Nail Salon">Nail salon</option>
                  </select>
                </Field>
                <Field label="Receptionist name" optional htmlFor="o-ai">
                  <input id="o-ai" className="input" value={data.ai_name} onChange={e => setField('ai_name', e.target.value)} placeholder="e.g. Alex" />
                </Field>
                <Field label="Time zone" htmlFor="o-tz" className="span-2">
                  <select id="o-tz" className="select" value={data.timezone} onChange={e => setField('timezone', e.target.value)}>
                    {!TIMEZONES.some(([v]) => v === data.timezone) && <option value={data.timezone}>{data.timezone}</option>}
                    {TIMEZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </Field>
              </div>
            </>
          )}

          {stepName === 'Services' && (
            <>
              <h2 className="step-title">What do you offer?</h2>
              <p className="step-sub">We filled in common services. Change the prices to match yours.</p>
              <div className="stack" style={{ gap: 8 }}>
                <div className="svc-edit-row svc-edit-head" aria-hidden="true"><span>Service</span><span>Price</span><span className="svc-dur">Length</span><span></span></div>
                {data.services.map((svc, i) => (
                  <div key={i} className="svc-edit-row">
                    <input className="input" aria-label="Service name" placeholder="Service name" value={svc.name} onChange={e => updateSvc(i, 'name', e.target.value)} />
                    <div className="input-group">
                      <span className="input-addon">$</span>
                      <input className="input" type="number" min="0" aria-label="Price" value={svc.price} onChange={e => updateSvc(i, 'price', e.target.value)} />
                    </div>
                    <div className="input-group input-group--suffix svc-dur">
                      <input className="input" type="number" min="5" step="5" aria-label="Length in minutes" value={svc.duration_minutes} onChange={e => updateSvc(i, 'duration_minutes', e.target.value)} />
                      <span className="input-addon">min</span>
                    </div>
                    <button className="btn btn--ghost btn--icon" aria-label={`Remove ${svc.name || 'service'}`} onClick={() => removeSvc(i)}><Icon name="trash" /></button>
                  </div>
                ))}
                <button className="btn btn--secondary" style={{ alignSelf: 'flex-start', marginTop: 4 }}
                  onClick={() => setData(d => ({ ...d, services: [...d.services, { name: '', price: '', duration_minutes: '30' }] }))}>
                  <Icon name="plus" />Add a service
                </button>
              </div>
            </>
          )}

          {stepName === 'Team' && (
            <>
              <h2 className="step-title">Who works with you?</h2>
              <p className="step-sub">
                Callers can ask for someone by name.
                {plan === 'starter' && ' Your Starter plan includes up to 4 people.'}
              </p>
              <div className="chips" style={{ marginBottom: 16 }}>
                {data.barbers.map((b, i) => (
                  <span key={i} className={`chip ${i === 0 ? 'chip--fixed' : ''}`}>
                    {b.name}{i === 0 && <span style={{ fontWeight: 400 }}>(you)</span>}
                    {i > 0 && (
                      <button className="chip-remove" aria-label={`Remove ${b.name}`} onClick={() => setData(d => ({ ...d, barbers: d.barbers.filter((_, j) => j !== i) }))}>
                        <Icon name="x" />
                      </button>
                    )}
                  </span>
                ))}
                {data.barbers.length === 0 && <span className="muted">No one added yet.</span>}
              </div>
              {data.barbers.length < teamLimit(plan) ? (
                <form className="row" style={{ flexWrap: 'nowrap' }} onSubmit={addBarber}>
                  <input className="input" placeholder="Name" aria-label="Team member name" value={newBarber} onChange={e => setNewBarber(e.target.value)} />
                  <button type="submit" className="btn btn--secondary" disabled={!newBarber.trim()}><Icon name="plus" />Add</button>
                </form>
              ) : (
                <p className="field-hint">You've reached the limit for your plan.</p>
              )}
            </>
          )}

          {stepName === 'Go live' && (
            <>
              <h2 className="step-title">You're almost live</h2>
              <p className="step-sub">Forward your shop's phone to your Bimbly number. From then on, every call gets answered.</p>
              <div className="forward-box">
                <div className="forward-label">Your Bimbly number</div>
                <div className="forward-number">{bizPhone ? fmtPhone(bizPhone) : 'Being set up'}</div>
              </div>
              <div className="instructions" style={{ marginTop: 24 }}>
                <div>
                  <h3>iPhone</h3>
                  <ol>
                    <li>Open <strong>Settings → Phone → Call Forwarding</strong></li>
                    <li>Turn on <strong>Call Forwarding</strong></li>
                    <li>Enter your Bimbly number</li>
                  </ol>
                </div>
                <div>
                  <h3>Android</h3>
                  <ol>
                    <li>Open <strong>Phone → Settings → Calls</strong></li>
                    <li>Tap <strong>Call forwarding → Always forward</strong></li>
                    <li>Enter your Bimbly number</li>
                  </ol>
                </div>
              </div>
              <p className="field-hint" style={{ marginTop: 16 }}>Using a landline? Your phone company can turn on forwarding for you.</p>
            </>
          )}

          {stepError && <div style={{ marginTop: 20 }}><Notice type="error">{stepError}</Notice></div>}

          <div className="step-actions">
            {step > 1 && <button className="btn btn--ghost" onClick={() => { setStepError(''); setStep(s => s - 1); }}><Icon name="back" />Back</button>}
            {step < last ? (
              <button className="btn btn--primary" onClick={() => {
                const err = validate(step);
                if (err) { setStepError(err); return; }
                setStepError('');
                setStep(s => s + 1);
              }}>Continue<Icon name="arrow" /></button>
            ) : (
              <button className="btn btn--primary" onClick={complete} disabled={saving}>
                {saving ? 'Finishing setup…' : "I've forwarded my number"}
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

// ── Routing (hash-based, so refresh and the back button work) ────────────────
function parseHash() {
  const parts = window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return { page: parts[0] || 'home', sub: parts[1] ? decodeURIComponent(parts[1]) : null };
}

const TITLES = {
  home: 'Dashboard',
  bookings: 'Bookings',
  queue: 'Walk-ins',
  clients: 'Clients',
  client: 'Client',
  settings: 'Settings',
  billing: 'Billing',
  onboarding: 'Setup wizard',
};

// ── App ───────────────────────────────────────────────────────────────────────
function App() {
  const [authed, setAuthed] = useState(false);
  const [route, setRoute] = useState(parseHash);
  const [business, setBusiness] = useState(null);
  const [clients, setClients] = useState([]);
  const [queue, setQueue] = useState([]);
  const [menuOpen, setMenuOpen] = useState(false);

  const go = useCallback((page, sub) => {
    const hash = '#/' + page + (sub ? '/' + encodeURIComponent(sub) : '');
    if (window.location.hash !== hash) window.location.hash = hash;
    else setRoute(parseHash());
    setMenuOpen(false);
  }, []);

  useEffect(() => {
    const onHash = () => { setRoute(parseHash()); setMenuOpen(false); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      localStorage.setItem('bimbly_token', urlToken);
      const url = new URL(window.location.href);
      url.searchParams.delete('token');
      window.history.replaceState({}, '', url);
    }
    if (!localStorage.getItem('bimbly_token')) {
      window.location.href = API_BASE + '/auth/dashboard/login';
      return;
    }
    setAuthed(true);
    api('/api/business').then(d => setBusiness(d.business || d)).catch(() => setBusiness({}));
    api('/api/clients').then(d => setClients(d.clients || [])).catch(() => {});
  }, []);

  // Keep the walk-in count fresh for the sidebar badge and the home page.
  useEffect(() => {
    if (!authed) return;
    const load = () => api('/api/queue').then(d => setQueue(d.queue || [])).catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [authed]);

  useEffect(() => {
    document.title = `${TITLES[route.page] || 'Dashboard'} | Bimbly`;
  }, [route.page]);

  // New clients arrive from calls, the booking page, walk-ins and bookings added
  // here, so refresh the client list whenever the Clients or Bookings page opens.
  useEffect(() => {
    if (!authed || !['clients', 'bookings'].includes(route.page)) return;
    api('/api/clients').then(d => setClients(d.clients || [])).catch(() => {});
  }, [authed, route.page]);

  const onBusinessUpdated = useCallback(patch => setBusiness(b => ({ ...(b || {}), ...patch })), []);

  // Wait for the shop (and who is signed in) so a team member never opens an owner page
  if (!authed || !business) return <div className="loading-screen"><div className="spinner"></div></div>;

  const { page, sub } = route;
  if (business.timezone) SHOP_TZ = business.timezone;
  SHOP_DEPOSIT_CENTS = business.deposit_amount || 0;
  VIEWER = business.viewer || { role: 'owner', name: '' };
  SHOP = business;
  let known = TITLES[page] ? page : 'home';
  if (isStaff() && !STAFF_PAGES.includes(known)) known = 'bookings';

  return (
    <div className="app-layout">
      <Sidebar page={known} go={go} business={business} open={menuOpen} onClose={() => setMenuOpen(false)} queueCount={queue.length} />
      <div className="main-area">
        <TopBar title={TITLES[known]} onMenu={() => setMenuOpen(true)} />
        <main className="content-area" id="main">
          {known === 'home'       && <DashboardHome business={business} go={go} queue={queue} />}
          {known === 'bookings'   && <BookingsPage business={business} clients={clients} go={go} initialDate={route.sub} />}
          {known === 'queue'      && <QueuePage business={business} go={go} onQueueChange={setQueue} />}
          {known === 'clients'    && <ClientsPage clients={clients} setClients={setClients} go={go} initialSearch={sub} />}
          {known === 'client'     && <ClientProfilePage key={sub} clientId={sub} setClients={setClients} go={go} />}
          {known === 'settings'   && <SettingsPage tab={sub} go={go} onBusinessUpdated={onBusinessUpdated} />}
          {known === 'billing'    && <BillingPage business={business} onBusinessUpdated={onBusinessUpdated} go={go} />}
          {known === 'onboarding' && <OnboardingPage go={go} />}
        </main>
      </div>
    </div>
  );
}

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<ToastProvider><App /></ToastProvider>);
