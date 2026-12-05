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
