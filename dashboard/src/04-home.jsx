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
