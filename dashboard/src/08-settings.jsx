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
