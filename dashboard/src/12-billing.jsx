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
