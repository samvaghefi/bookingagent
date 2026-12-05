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
