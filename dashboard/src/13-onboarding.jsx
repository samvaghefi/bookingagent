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
