/**
 * Bimbly plans: names, prices, team-member limits and what each plan includes.
 *
 * ONE SOURCE OF TRUTH, used by:
 *   - the dashboard (Billing page, Settings → Team limit, setup wizard): loaded by
 *     dashboard/index.html before app.jsx, as window.BimblyPlans
 *   - the competitor monitor (competitor-monitor/bimbly-context.js): require()d, so
 *     the daily intel email and research report always describe what's really sold
 *
 * Wording matches the bimblyai.com pricing page. Change a plan here and both follow.
 */
(function (root, factory) {
  const plans = factory();
  if (typeof module === 'object' && module.exports) module.exports = plans;
  else root.BimblyPlans = plans;
})(typeof self !== 'undefined' ? self : this, function () {
  const PLAN_ORDER = ['solo', 'starter', 'pro'];

  const PLAN_INFO = {
    solo: {
      name: 'Solo', who: 'Just you', price: 39, teamLimit: 1,
      features: ['1 team member', 'Everything every plan includes', '"Powered by Bimbly" shown on your booking page'],
    },
    starter: {
      name: 'Starter', who: '2 to 4 people', price: 99, teamLimit: 4,
      features: ['Up to 4 team members, each with their own calendar', 'Your logo on your booking page', 'Download your bookings and client list'],
    },
    pro: {
      name: 'Pro', who: '5 or more people', price: 199, teamLimit: Infinity,
      features: ['5 or more team members', 'Everything in Starter', 'Priority support from real people, with faster replies'],
    },
  };

  const EVERY_PLAN = [
    'Answers every call, day and night, with no call limit',
    "Books into each person's calendar",
    'Text confirmations and reminders',
    'Your own booking page for Google Maps and Instagram',
    'Walk-in line with a QR code',
    'Deposits to cut no-shows',
    'Client history for every customer',
    'Your bookings and numbers at a glance',
  ];

  function teamLimit(plan) {
    return (PLAN_INFO[plan] || PLAN_INFO.solo).teamLimit;
  }

  return { PLAN_ORDER, PLAN_INFO, EVERY_PLAN, teamLimit, CURRENCY: 'CAD' };
});
