'use strict';

// Fake Supabase: records updates, answers selects from small in-memory tables
function fakeDb(tables) {
  const updates = [];
  const from = (table) => {
    const filters = [];
    let patch = null;
    const api = {
      select: () => api,
      update: (p) => { patch = p; return api; },
      eq: (k, v) => { filters.push([k, v]); return patch ? (finish(), api) : api; },
      neq: () => api,
      maybeSingle: () => Promise.resolve({ data: rows()[0] || null }),
      single: () => Promise.resolve({ data: rows()[0] || null }),
      then: (r) => r({ data: rows(), error: null }),
    };
    const rows = () => (tables[table] || []).filter(r => filters.every(([k, v]) => r[k] === v));
    let done = false;
    const finish = () => { if (!done) { done = true; updates.push({ table, patch, filters }); } };
    return api;
  };
  return { from, updates };
}

const STRIPE = {
  setupIntents: { retrieve: jest.fn().mockResolvedValue({ payment_method: 'pm_1' }) },
  paymentIntents: { create: jest.fn().mockResolvedValue({ id: 'pi_dep' }) },
  refunds: { create: jest.fn().mockResolvedValue({ id: 're_1' }) },
  accounts: { create: jest.fn().mockResolvedValue({ id: 'acct_new' }) },
  accountLinks: { create: jest.fn().mockResolvedValue({ url: 'https://connect.stripe.com/setup/x' }) },
};

function load(tables) {
  jest.resetModules();
  const db = fakeDb(tables);
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => db }));
  jest.doMock('stripe', () => Object.assign(() => STRIPE, { webhooks: { constructEvent: jest.fn() } }));
  process.env.STRIPE_TEST_SECRET_KEY = 'sk_test_x';
  process.env.STRIPE_SECRET_KEY = 'sk_live_x';
  return { payments: require('../../server/paymentsService'), db };
}

const SHOP = { id: 'biz1', name: 'Fade Room', payments_mode: 'test', stripe_connect_account_id: 'acct_1', stripe_connect_status: 'active', deposit_enabled: true, deposit_amount: 2000 };
const BOOKING = { id: 'bk1', business_id: 'biz1', status: 'confirmed', payment_status: 'pending', payment_required: true, stripe_checkout_session_id: 'cs_1' };

const ev = (type, object, account = 'acct_1') => ({ type, account, data: { object } });
const patches = db => db.updates.filter(u => u.table === 'bookings').map(u => u.patch);

describe('gates', () => {
  const { payments } = load({});
  test('only shops with payments_mode can use payments', () => {
    expect(payments.paymentsAvailable({})).toBe(false);
    expect(payments.paymentsAvailable({ payments_mode: 'test' })).toBe(true);
  });
  test('deposits need an active Stripe account', () => {
    expect(payments.depositsActive({ ...SHOP, stripe_connect_status: 'pending' })).toBe(false);
    expect(payments.depositsActive({ ...SHOP, payments_mode: null })).toBe(false);
    expect(payments.depositsActive(SHOP)).toBe(true);
  });
  test('test shops use sandbox keys', () => {
    expect(payments.modeFor(SHOP)).toBe('test');
    expect(payments.modeFor({ payments_mode: 'live' })).toBe(process.env.TEST_MODE === 'true' ? 'test' : 'live');
  });
  test('account status', () => {
    expect(payments.statusFromAccount({ charges_enabled: true, payouts_enabled: true })).toBe('active');
    expect(payments.statusFromAccount({ details_submitted: true })).toBe('review');
    expect(payments.statusFromAccount({})).toBe('pending');
  });
});

describe('handleConnectEvent', () => {
  test('paid booking: marked paid and the shop/customer get notified', async () => {
    const { payments, db } = load({ businesses: [SHOP], bookings: [BOOKING] });
    const onPaid = jest.fn();
    const r = await payments.handleConnectEvent(ev('checkout.session.completed', {
      id: 'cs_1', payment_status: 'paid', payment_intent: 'pi_1', amount_total: 3500,
      metadata: { kind: 'booking_payment', booking_id: 'bk1' },
    }), { onPaid });
    expect(r).toBe('booking paid');
    expect(patches(db)[0]).toMatchObject({ payment_status: 'paid', stripe_payment_intent_id: 'pi_1', payment_amount: 3500 });
    expect(onPaid).toHaveBeenCalled();
  });

  test('optional payment already confirmed: no second confirmation text', async () => {
    const { payments } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, payment_required: false, sms_sent: true }] });
    const onPaid = jest.fn();
    await payments.handleConnectEvent(ev('checkout.session.completed', {
      payment_status: 'paid', payment_intent: 'pi_1', amount_total: 3500, metadata: { kind: 'booking_payment', booking_id: 'bk1' },
    }), { onPaid });
    expect(onPaid).not.toHaveBeenCalled();
  });

  test('optional "Pay now": confirmation text only once paid', async () => {
    const { payments } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, payment_required: false, sms_sent: false }] });
    const onPaid = jest.fn();
    await payments.handleConnectEvent(ev('checkout.session.completed', {
      payment_status: 'paid', payment_intent: 'pi_1', amount_total: 3500, metadata: { kind: 'booking_payment', booking_id: 'bk1' },
    }), { onPaid });
    expect(onPaid).toHaveBeenCalledTimes(1);
  });

  test('optional "Pay now" abandoned: confirmed to pay at the shop, texts sent then', async () => {
    const { payments } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, payment_required: false }] });
    const onPayLater = jest.fn();
    await payments.handleConnectEvent(ev('checkout.session.expired', { id: 'cs_1', metadata: { kind: 'booking_payment', booking_id: 'bk1' } }), { onPayLater });
    expect(onPayLater).toHaveBeenCalledWith(SHOP, expect.objectContaining({ payment_status: 'pay_in_person' }));
  });

  test('online booking waiting for its deposit card: confirmed once the card is saved', async () => {
    const { payments } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, payment_status: 'pay_in_person', deposit_status: 'pending' }] });
    const onPaid = jest.fn();
    const r = await payments.handleConnectEvent(ev('checkout.session.completed', {
      setup_intent: 'seti_1', customer: 'cus_1', metadata: { kind: 'deposit', booking_id: 'bk1', hold: '1' },
    }), { onPaid });
    expect(r).toBe('deposit secured');
    expect(onPaid).toHaveBeenCalledTimes(1);
  });

  test('deposit link sent by text (phone booking): saving the card sends no second confirmation', async () => {
    const { payments } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, deposit_status: 'pending' }] });
    const onPaid = jest.fn();
    await payments.handleConnectEvent(ev('checkout.session.completed', {
      setup_intent: 'seti_1', customer: 'cus_1', metadata: { kind: 'deposit', booking_id: 'bk1' },
    }), { onPaid });
    expect(onPaid).not.toHaveBeenCalled();
  });

  test('online booking whose deposit card page expired: cancelled, time freed', async () => {
    const { payments, db } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, deposit_status: 'pending' }] });
    const r = await payments.handleConnectEvent(ev('checkout.session.expired', { id: 'cs_1', metadata: { kind: 'deposit', booking_id: 'bk1', hold: '1' } }));
    expect(r).toBe('booking without deposit cancelled');
    expect(patches(db)[0]).toMatchObject({ status: 'cancelled', deposit_status: 'none' });
  });

  test('deposit page from a texted link expiring never cancels the booking', async () => {
    const { payments, db } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, deposit_status: 'pending' }] });
    const r = await payments.handleConnectEvent(ev('checkout.session.expired', { id: 'cs_1', metadata: { kind: 'deposit', booking_id: 'bk1' } }));
    expect(r).toBe('ignored');
    expect(patches(db)).toHaveLength(0);
  });

  test('required payment never made: booking cancelled, time freed', async () => {
    const { payments, db } = load({ businesses: [SHOP], bookings: [BOOKING] });
    const r = await payments.handleConnectEvent(ev('checkout.session.expired', { id: 'cs_1', metadata: { kind: 'booking_payment', booking_id: 'bk1' } }));
    expect(r).toBe('unpaid booking cancelled');
    expect(patches(db)[0]).toMatchObject({ status: 'cancelled' });
  });

  test('optional payment abandoned: stays booked, pay at the shop', async () => {
    const { payments, db } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, payment_required: false }] });
    await payments.handleConnectEvent(ev('checkout.session.expired', { id: 'cs_1', metadata: { kind: 'booking_payment', booking_id: 'bk1' } }));
    expect(patches(db)[0]).toEqual({ payment_status: 'pay_in_person' });
  });

  test('an older expired session is ignored', async () => {
    const { payments, db } = load({ businesses: [SHOP], bookings: [BOOKING] });
    const r = await payments.handleConnectEvent(ev('checkout.session.expired', { id: 'cs_old', metadata: { kind: 'booking_payment', booking_id: 'bk1' } }));
    expect(r).toBe('ignored');
    expect(patches(db)).toHaveLength(0);
  });

  test('deposit card saved on the shop account', async () => {
    const { payments, db } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, deposit_status: 'pending' }] });
    await payments.handleConnectEvent(ev('checkout.session.completed', {
      setup_intent: 'seti_1', customer: 'cus_1', metadata: { kind: 'deposit', booking_id: 'bk1' },
    }));
    expect(patches(db)[0]).toMatchObject({ deposit_status: 'secured', stripe_payment_method_id: 'pm_1', stripe_account_id: 'acct_1' });
  });

  test('event from another shop\'s account cannot touch this booking', async () => {
    const other = { ...SHOP, id: 'biz2', stripe_connect_account_id: 'acct_2' };
    const { payments, db } = load({ businesses: [SHOP, other], bookings: [BOOKING] });
    const r = await payments.handleConnectEvent(ev('checkout.session.completed', {
      payment_status: 'paid', metadata: { kind: 'booking_payment', booking_id: 'bk1' },
    }, 'acct_2'));
    expect(r).toBe('ignored: booking not found');
    expect(patches(db)).toHaveLength(0);
  });

  test('account.updated saves the status from Stripe now, not from a stale event', async () => {
    const { payments, db } = load({ businesses: [{ ...SHOP, stripe_connect_status: 'pending' }] });
    STRIPE.accounts.retrieve = jest.fn().mockResolvedValue({ charges_enabled: true, payouts_enabled: true });
    // an older event that arrives late, saying payouts weren't ready yet
    await payments.handleConnectEvent(ev('account.updated', { charges_enabled: true, payouts_enabled: false, details_submitted: true }));
    expect(STRIPE.accounts.retrieve).toHaveBeenCalledWith('acct_1');
    expect(db.updates.find(u => u.table === 'businesses').patch).toEqual({ stripe_connect_status: 'active' });
  });
});

describe('charges happen on the shop\'s own account', () => {
  test('no-show deposit', async () => {
    const { payments } = load({});
    await payments.chargeNoShow(SHOP, { id: 'bk1', stripe_customer_id: 'cus_1', stripe_payment_method_id: 'pm_1', stripe_account_id: 'acct_1' });
    const [params, opts] = STRIPE.paymentIntents.create.mock.calls.at(-1);
    expect(params.amount).toBe(2000);
    expect(params.application_fee_amount).toBeUndefined();
    expect(opts).toEqual({ stripeAccount: 'acct_1' });
  });

  test('refund', async () => {
    const { payments } = load({});
    await payments.refundBooking(SHOP, { id: 'bk1', payment_status: 'paid', stripe_payment_intent_id: 'pi_1', stripe_account_id: 'acct_1' });
    expect(STRIPE.refunds.create).toHaveBeenLastCalledWith({ payment_intent: 'pi_1' }, { stripeAccount: 'acct_1' });
  });

  test('refund refused without an online payment', async () => {
    const { payments } = load({});
    await expect(payments.refundBooking(SHOP, { payment_status: 'pay_in_person' })).rejects.toMatchObject({ status: 400 });
  });
});

describe('setup and pricing', () => {
  test('new shop account: Stripe bills the shop and carries losses (Bimbly is not liable)', async () => {
    const { payments, db } = load({});
    const url = await payments.onboardingLink({ id: 'biz9', name: 'Shop', email: 'a@b.c', payments_mode: 'test' });
    expect(url).toMatch(/connect\.stripe\.com/);
    const params = STRIPE.accounts.create.mock.calls.at(-1)[0];
    expect(params.controller).toEqual({ stripe_dashboard: { type: 'full' }, fees: { payer: 'account' }, losses: { payments: 'stripe' } });
    expect(params.type).toBeUndefined();
    expect(params.capabilities).toEqual({ card_payments: { requested: true }, transfers: { requested: true } });
    expect(db.updates[0].patch).toMatchObject({ stripe_connect_account_id: 'acct_new', stripe_connect_status: 'pending' });
  });

  test('shops without payments can\'t start setup', async () => {
    const { payments } = load({});
    await expect(payments.onboardingLink({ id: 'x' })).rejects.toMatchObject({ status: 403 });
  });

  test('price comes from the menu, plus the province\'s tax', async () => {
    const { payments } = load({ services: [{ name: "Men's Haircut", price: 35, business_id: 'biz1', is_active: true }, { name: 'Free consult', price: 0, business_id: 'biz1', is_active: true }] });
    const priced = await payments.priceServices({ ...SHOP, province: 'ON' }, ["men's haircut"]);
    expect(priced).toMatchObject({ subtotal: 3500, tax: 455, total: 3955 });
    expect(await payments.priceServices({ ...SHOP, province: 'ON' }, ['Free consult'])).toBeNull();
  });
});

describe('syncBookingPayment (customer back from Stripe)', () => {
  test('marks the booking paid when Stripe says the Checkout is complete', async () => {
    const { payments, db } = load({ businesses: [SHOP], bookings: [{ ...BOOKING, payment_required: false, stripe_account_id: 'acct_1' }] });
    STRIPE.checkout = { sessions: { retrieve: jest.fn().mockResolvedValue({ id: 'cs_1', status: 'complete', payment_status: 'paid', payment_intent: 'pi_9', amount_total: 4520, metadata: { kind: 'booking_payment', booking_id: 'bk1' } }) } };
    expect(await payments.syncBookingPayment(SHOP, { ...BOOKING, stripe_account_id: 'acct_1' })).toBe('booking paid');
    expect(STRIPE.checkout.sessions.retrieve).toHaveBeenCalledWith('cs_1', { stripeAccount: 'acct_1' });
    expect(patches(db)[0]).toMatchObject({ payment_status: 'paid', stripe_payment_intent_id: 'pi_9' });
  });

  test('leaves it alone while unpaid', async () => {
    const { payments, db } = load({ businesses: [SHOP], bookings: [BOOKING] });
    STRIPE.checkout = { sessions: { retrieve: jest.fn().mockResolvedValue({ status: 'open' }) } };
    expect(await payments.syncBookingPayment(SHOP, BOOKING)).toBe('not paid yet');
    expect(patches(db)).toHaveLength(0);
  });
});

describe('createBookingCheckout', () => {
  test('charges on the shop account, adds HST lines and asks Stripe to email a receipt', async () => {
    const { payments } = load({});
    STRIPE.checkout = { sessions: { create: jest.fn().mockResolvedValue({ id: 'cs_n', url: 'https://checkout.stripe.com/x' }) } };
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
    await payments.createBookingCheckout({ ...SHOP, province: 'ON' },
      { id: 'bk1', customer_email: 'a@b.com', appointment_date: '2026-12-16', appointment_time: '10:00:00' },
      { items: [{ name: 'Skin Fade', cents: 4000 }], taxes: [{ label: 'HST', rate: 0.13, cents: 520 }], tax: 520, total: 4520 });
    const [params, opts] = STRIPE.checkout.sessions.create.mock.calls[0];
    expect(opts).toEqual({ stripeAccount: 'acct_1' });
    expect(params.payment_intent_data.receipt_email).toBe('a@b.com');
    expect(params.payment_intent_data.application_fee_amount).toBeUndefined();
    expect(params.line_items.map(l => [l.price_data.product_data.name, l.price_data.unit_amount])).toEqual([['Skin Fade', 4000], ['HST 13%', 520]]);
  });
});
