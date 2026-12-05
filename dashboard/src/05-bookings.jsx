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
