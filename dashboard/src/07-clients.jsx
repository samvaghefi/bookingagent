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
