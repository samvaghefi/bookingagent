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
