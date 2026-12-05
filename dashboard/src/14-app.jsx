// ── Routing (hash-based, so refresh and the back button work) ────────────────
function parseHash() {
  const parts = window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return { page: parts[0] || 'home', sub: parts[1] ? decodeURIComponent(parts[1]) : null };
}

const TITLES = {
  home: 'Dashboard',
  bookings: 'Bookings',
  queue: 'Walk-ins',
  clients: 'Clients',
  client: 'Client',
  settings: 'Settings',
  billing: 'Billing',
  onboarding: 'Setup wizard',
};

// ── App ───────────────────────────────────────────────────────────────────────
function App() {
  const [authed, setAuthed] = useState(false);
  const [route, setRoute] = useState(parseHash);
  const [business, setBusiness] = useState(null);
  const [clients, setClients] = useState([]);
  const [queue, setQueue] = useState([]);
  const [menuOpen, setMenuOpen] = useState(false);

  const go = useCallback((page, sub) => {
    const hash = '#/' + page + (sub ? '/' + encodeURIComponent(sub) : '');
    if (window.location.hash !== hash) window.location.hash = hash;
    else setRoute(parseHash());
    setMenuOpen(false);
  }, []);

  useEffect(() => {
    const onHash = () => { setRoute(parseHash()); setMenuOpen(false); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      localStorage.setItem('bimbly_token', urlToken);
      const url = new URL(window.location.href);
      url.searchParams.delete('token');
      window.history.replaceState({}, '', url);
    }
    if (!localStorage.getItem('bimbly_token')) {
      window.location.href = API_BASE + '/auth/dashboard/login';
      return;
    }
    setAuthed(true);
    api('/api/business').then(d => setBusiness(d.business || d)).catch(() => setBusiness({}));
    api('/api/clients').then(d => setClients(d.clients || [])).catch(() => {});
  }, []);

  // Keep the walk-in count fresh for the sidebar badge and the home page.
  useEffect(() => {
    if (!authed) return;
    const load = () => api('/api/queue').then(d => setQueue(d.queue || [])).catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [authed]);

  useEffect(() => {
    document.title = `${TITLES[route.page] || 'Dashboard'} | Bimbly`;
  }, [route.page]);

  // New clients arrive from calls, the booking page, walk-ins and bookings added
  // here, so refresh the client list whenever the Clients or Bookings page opens.
  useEffect(() => {
    if (!authed || !['clients', 'bookings'].includes(route.page)) return;
    api('/api/clients').then(d => setClients(d.clients || [])).catch(() => {});
  }, [authed, route.page]);

  const onBusinessUpdated = useCallback(patch => setBusiness(b => ({ ...(b || {}), ...patch })), []);

  // Wait for the shop (and who is signed in) so a team member never opens an owner page
  if (!authed || !business) return <div className="loading-screen"><div className="spinner"></div></div>;

  const { page, sub } = route;
  if (business.timezone) SHOP_TZ = business.timezone;
  SHOP_DEPOSIT_CENTS = business.deposit_amount || 0;
  VIEWER = business.viewer || { role: 'owner', name: '' };
  SHOP = business;
  let known = TITLES[page] ? page : 'home';
  if (isStaff() && !STAFF_PAGES.includes(known)) known = 'bookings';

  return (
    <div className="app-layout">
      <Sidebar page={known} go={go} business={business} open={menuOpen} onClose={() => setMenuOpen(false)} queueCount={queue.length} />
      <div className="main-area">
        <TopBar title={TITLES[known]} onMenu={() => setMenuOpen(true)} />
        <main className="content-area" id="main">
          {known === 'home'       && <DashboardHome business={business} go={go} queue={queue} />}
          {known === 'bookings'   && <BookingsPage business={business} clients={clients} go={go} initialDate={route.sub} />}
          {known === 'queue'      && <QueuePage business={business} go={go} onQueueChange={setQueue} />}
          {known === 'clients'    && <ClientsPage clients={clients} setClients={setClients} go={go} initialSearch={sub} />}
          {known === 'client'     && <ClientProfilePage key={sub} clientId={sub} setClients={setClients} go={go} />}
          {known === 'settings'   && <SettingsPage tab={sub} go={go} onBusinessUpdated={onBusinessUpdated} />}
          {known === 'billing'    && <BillingPage business={business} onBusinessUpdated={onBusinessUpdated} go={go} />}
          {known === 'onboarding' && <OnboardingPage go={go} />}
        </main>
      </div>
    </div>
  );
}

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<ToastProvider><App /></ToastProvider>);
