'use strict';

/**
 * Customer-facing pages after paying online: the booking confirmation (paid,
 * or payment still being confirmed) and short message pages. Styled like the
 * booking page. All CSS is scoped to classes: browser extensions inject their
 * own <div>s, and a bare `div {}` rule would style those too.
 */
const { DateTime } = require('luxon');
const { escapeHtml } = require('./security');
const { bookingPageUrl } = require('./appUrl');

const CSS = `
*,*::before,*::after{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#111827;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 16px}
.pp-card{background:#fff;border-radius:16px;box-shadow:0 1px 4px rgba(0,0,0,.08);max-width:460px;width:100%;padding:32px 28px;text-align:center}
.pp-logo{max-height:64px;max-width:180px;object-fit:contain;border-radius:6px;margin-bottom:8px}
.pp-shop{font-size:13px;color:#6b7280;margin:0 0 14px}
.pp-icon{width:56px;height:56px;border-radius:50%;display:flex;align-items:center;justify-content:center;margin:0 auto 14px;font-size:28px}
.pp-icon--ok{background:#dcfce7;color:#15803d}.pp-icon--wait{background:#fef3c7;color:#92400e}.pp-icon--info{background:#ede9fe;color:#534AB7}
.pp-title{font-size:22px;font-weight:700;margin:0 0 6px}
.pp-sub{font-size:15px;color:#374151;line-height:1.5;margin:0 0 18px}
.pp-summary{background:#f8fafc;border-radius:12px;padding:14px 16px;text-align:left;font-size:14px;line-height:1.5;margin:0 0 18px}
.pp-row{display:flex;justify-content:space-between;gap:12px;padding:4px 0}
.pp-row span:first-child{color:#6b7280}.pp-row span:last-child{font-weight:600;text-align:right}
.pp-row--total{border-top:1px solid #e5e7eb;margin-top:6px;padding-top:10px}
.pp-actions{display:flex;flex-direction:column;gap:8px}
.pp-btn{display:block;padding:12px 16px;border-radius:10px;font-weight:700;font-size:15px;text-decoration:none;text-align:center}
.pp-btn--primary{background:#534AB7;color:#fff}.pp-btn--primary:hover{background:#4338ca}
.pp-btn--secondary{background:#fff;color:#374151;border:1.5px solid #e5e7eb}.pp-btn--secondary:hover{border-color:#534AB7;color:#534AB7}
.pp-note{font-size:13px;color:#6b7280;margin:14px 0 0;line-height:1.5}
.pp-foot{font-size:12px;color:#9ca3af;text-align:center;margin-top:16px}.pp-foot a{color:#6b7280;margin:0 6px}`;

function shell(title, inner, { refresh } = {}) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">`
    + (refresh ? `<meta http-equiv="refresh" content="${refresh}">` : '')
    + `<title>${escapeHtml(title)}</title><style>${CSS}</style></head><body>`
    + `<main class="pp-card">${inner}</main>`
    + `<p class="pp-foot">Powered by Bimbly · <a href="/legal/terms">Terms</a><a href="/legal/privacy">Privacy</a></p></body></html>`;
}

function header(business) {
  if (!business) return '';
  return (business.logo_url ? `<img class="pp-logo" src="${escapeHtml(business.logo_url)}" alt="">` : '')
    + `<p class="pp-shop">${escapeHtml(business.name || '')}</p>`;
}

// +14165550100 → (416) 555-0100
function fmtPhone(p) {
  const d = String(p || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(p || '');
}

const money = cents => `$${(Number(cents || 0) / 100).toFixed(2)}`;

function startOf(business, booking) {
  return DateTime.fromISO(`${booking.appointment_date}T${String(booking.appointment_time).slice(0, 5)}`,
    { zone: business.timezone || 'America/Toronto' });
}

// "Thursday, December 10 at 10:30 AM"
function whenText(business, booking) {
  const dt = startOf(business, booking);
  return dt.isValid ? `${dt.toFormat('cccc, LLLL d')} at ${dt.toFormat('h:mm a')}` : `${booking.appointment_date} ${booking.appointment_time}`;
}

function services(booking) {
  return (booking.service_ids || []).join(' + ') || 'Appointment';
}

function googleCalendarUrl(business, booking) {
  const start = startOf(business, booking);
  if (!start.isValid) return null;
  const end = start.plus({ minutes: booking.duration_minutes || 60 });
  const f = d => d.toUTC().toFormat("yyyyLLdd'T'HHmmss'Z'");
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${services(booking)} at ${business.name}`,
    dates: `${f(start)}/${f(end)}`,
    location: business.address || '',
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

// .ics file for Apple Calendar / Outlook
function icsFile(business, booking) {
  const start = startOf(business, booking);
  const end = start.plus({ minutes: booking.duration_minutes || 60 });
  const f = d => d.toUTC().toFormat("yyyyLLdd'T'HHmmss'Z'");
  const esc = s => String(s || '').replace(/[\\;,]/g, m => `\\${m}`).replace(/\r?\n/g, '\\n');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Bimbly//Booking//EN', 'BEGIN:VEVENT',
    `UID:${booking.id}@bimblyai.com`, `DTSTAMP:${f(DateTime.utc())}`,
    `DTSTART:${f(start)}`, `DTEND:${f(end)}`,
    `SUMMARY:${esc(`${services(booking)} at ${business.name}`)}`,
    business.address ? `LOCATION:${esc(business.address)}` : null,
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean).join('\r\n');
}

/**
 * The page the customer lands on after Stripe.
 * paid → "You're booked"; otherwise → "Confirming your payment" (reloads itself).
 */
function confirmationPage(business, booking, { icsHref } = {}) {
  const paid = booking.payment_status === 'paid';
  const cardSaved = !paid && booking.deposit_status === 'secured';
  const done = paid || cardSaved;
  const waitTitle = booking.payment_status !== 'pending' && booking.deposit_status === 'pending' ? 'Confirming your card' : 'Confirming your payment';
  const rows = [
    ['Service', services(booking)],
    ['When', whenText(business, booking)],
    booking.preferred_barber ? ['With', booking.preferred_barber] : null,
    business.address ? ['Where', business.address] : null,
  ].filter(Boolean);
  const amountRows = [];
  if (booking.payment_amount) {
    const tax = booking.tax_amount || 0;
    if (tax) {
      const taxName = require('./salesTax').taxRates({ ...business, collect_sales_tax: true }).map(t => t.label).join(' + ') || 'Tax';
      amountRows.push(['Subtotal', money(booking.payment_amount - tax)]);
      amountRows.push([taxName, money(tax)]);
    }
    amountRows.push([paid ? 'Paid' : 'Amount', money(booking.payment_amount), 'total']);
  }
  if (cardSaved && business.deposit_amount) {
    amountRows.push(['Payment', 'At the shop', 'total']);
    amountRows.push(['No-show fee', `${money(business.deposit_amount)}, only if you miss it`]);
  }
  const summary = `<div class="pp-summary">`
    + rows.map(([k, v]) => `<div class="pp-row"><span>${escapeHtml(k)}</span><span>${escapeHtml(v)}</span></div>`).join('')
    + amountRows.map(([k, v, cls]) => `<div class="pp-row${cls ? ' pp-row--total' : ''}"><span>${escapeHtml(k)}</span><span>${escapeHtml(v)}</span></div>`).join('')
    + `</div>`;

  const gcal = googleCalendarUrl(business, booking);
  const actions = done ? `<div class="pp-actions">`
    + (gcal ? `<a class="pp-btn pp-btn--primary" href="${escapeHtml(gcal)}" target="_blank" rel="noopener">Add to Google Calendar</a>` : '')
    + (icsHref ? `<a class="pp-btn pp-btn--secondary" href="${escapeHtml(icsHref)}">Add to Apple or Outlook calendar</a>` : '')
    + `</div>` : '';

  const inner = header(business)
    + (done
      ? `<div class="pp-icon pp-icon--ok" aria-hidden="true">✓</div><h1 class="pp-title">You're booked</h1>`
        + `<p class="pp-sub">${paid ? 'Your payment went through' : 'Your card is saved'} and your appointment is confirmed. We've sent the details to your phone.</p>`
      : `<div class="pp-icon pp-icon--wait" aria-hidden="true">…</div><h1 class="pp-title">${waitTitle}</h1>`
        + `<p class="pp-sub">This usually takes a few seconds. This page will update by itself.</p>`)
    + summary + actions
    + `<p class="pp-note">Need to change or cancel? Contact ${escapeHtml(business.name)}${business.phone ? ` at <a href="tel:${escapeHtml(business.phone)}">${escapeHtml(fmtPhone(business.phone))}</a>` : ''}.`
    + `</p>`;
  return shell(done ? "You're booked" : waitTitle, inner, { refresh: done ? null : 4 });
}

// Short message page: title, text, optional button
function messagePage(business, title, body, link, tone = 'info') {
  const icon = { ok: '✓', wait: '…', info: 'i' }[tone] || 'i';
  return shell(title, header(business)
    + `<div class="pp-icon pp-icon--${tone}" aria-hidden="true">${icon}</div>`
    + `<h1 class="pp-title">${escapeHtml(title)}</h1><p class="pp-sub">${escapeHtml(body)}</p>`
    + (link ? `<div class="pp-actions"><a class="pp-btn pp-btn--primary" href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></div>` : ''));
}

function bookAgainLink(business, label = 'Book again') {
  return business && business.booking_slug ? { href: bookingPageUrl(business.booking_slug), label } : null;
}

module.exports = { confirmationPage, messagePage, icsFile, bookAgainLink, whenText, googleCalendarUrl };
