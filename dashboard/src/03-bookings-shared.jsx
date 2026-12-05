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
