'use strict';

/**
 * Walk-in "your place in line" page (2026-12-04).
 *
 * When someone joins the walk-in line they're texted a link to /line/<token> (and the
 * check-in form takes them straight there). The page shows the whole line, view only,
 * and refreshes itself. Decided with the user 2026-12-01:
 *   - branded for the shop (name, address, logo if set) + a small "Powered by Bimbly"
 *   - everyone in line shown as first name + last initial ("Alex M."), their own row
 *     highlighted ("You · #3"); never phone numbers or services
 *   - view only: no leave / swap / edit
 * The token is unguessable (queueService.newStatusToken), never the row id.
 */

const { escapeHtml, jsonForScript } = require('./security');

const REFRESH_SECONDS = 15;
const ACTIVE = new Set(['waiting', 'notified']);

// "Alex Morgan" → "Alex M.", "alex" → "Alex", "Mary Jane Smith" → "Mary S."
function shortName(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return 'Guest';
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1);
  const first = cap(words[0]);
  return words.length > 1 ? `${first} ${words[words.length - 1].charAt(0).toUpperCase()}.` : first;
}

/**
 * Pure. queue = the shop's active line in order (queueService.getActiveQueue), entry = this
 * person's row. Returns what the page shows; nothing in it but short names and positions.
 *   state: 'waiting' | 'up' (the shop tapped Notify) | 'served' | 'gone' (no-show, removed, expired)
 */
function queueView(queue, entry) {
  const list = queue || [];
  const mine = list.findIndex(e => e.id === entry.id);
  let state;
  if (mine >= 0 && entry.status === 'notified') state = 'up';
  else if (mine >= 0) state = 'waiting';
  else if (entry.status === 'served') state = 'served';
  else state = 'gone';
  const rows = ACTIVE.has(entry.status) && mine >= 0
    ? list.map((e, i) => ({ position: i + 1, name: e.id === entry.id ? 'You' : shortName(e.customer_name), you: e.id === entry.id, up: e.status === 'notified' }))
    : [];
  return { state, position: mine >= 0 ? mine + 1 : null, ahead: mine >= 0 ? mine : null, total: list.length, rows };
}

function page(business, token) {
  const name = escapeHtml(business.name || 'Walk-in line');
  const address = business.address ? `<p class="addr">${escapeHtml(business.address)}</p>` : '';
  const logo = business.logo_url ? `<img class="logo" src="${escapeHtml(business.logo_url)}" alt="">` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Your place in line · ${name}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #f6f5f2; color: #1c1b19; min-height: 100vh; padding: 20px 16px 32px; }
    .wrap { max-width: 440px; margin: 0 auto; }
    header { text-align: center; margin-bottom: 18px; }
    .logo { max-height: 56px; max-width: 180px; margin-bottom: 10px; object-fit: contain; }
    h1 { font-size: 20px; font-weight: 700; }
    .addr { font-size: 13px; color: #6b6760; margin-top: 4px; }
    .card { background: #fff; border-radius: 14px; padding: 22px 20px; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
    .status { text-align: center; padding-bottom: 18px; }
    .big { font-size: 44px; font-weight: 800; line-height: 1.1; }
    .label { font-size: 15px; color: #6b6760; margin-top: 6px; }
    .up .big { color: #1a7f4b; font-size: 30px; }
    .note { font-size: 14px; color: #3d3a35; margin-top: 10px; line-height: 1.5; }
    ol { list-style: none; border-top: 1px solid #ece9e3; }
    li { display: flex; justify-content: space-between; padding: 11px 4px; border-bottom: 1px solid #f1efea; font-size: 15px; }
    li .n { color: #8a857c; width: 34px; }
    li .who { flex: 1; }
    li .tag { font-size: 12px; color: #1a7f4b; font-weight: 600; }
    li.you { background: #fff4e5; border-radius: 8px; font-weight: 700; border-bottom-color: transparent; }
    .updated { text-align: center; font-size: 12px; color: #8a857c; margin-top: 12px; }
    footer { text-align: center; font-size: 12px; color: #8a857c; margin-top: 26px; }
    footer a { color: inherit; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>${logo}<h1>${name}</h1>${address}</header>
    <div class="card"><div id="view"><p class="label" style="text-align:center">Loading your place in line…</p></div></div>
    <p class="updated" id="updated"></p>
    <footer>Powered by <a href="https://bimblyai.com" target="_blank" rel="noopener">Bimbly</a></footer>
  </div>
  <script>
    var URL_DATA = ${jsonForScript(`/line/${encodeURIComponent(token)}/data`)};
    var REFRESH = ${REFRESH_SECONDS * 1000};
    function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function render(d) {
      var v = document.getElementById('view'), h = '';
      if (d.state === 'up') {
        h = '<div class="status up"><div class="big">It\\'s your turn!</div><p class="note">Please come to the front now.</p></div>';
      } else if (d.state === 'waiting') {
        var ahead = d.ahead === 0 ? 'You\\'re next' : (d.ahead === 1 ? '1 person ahead of you' : d.ahead + ' people ahead of you');
        h = '<div class="status"><div class="big">#' + d.position + '</div><p class="label">' + ahead + '</p><p class="note">We\\'ll text you when it\\'s your turn. This page updates by itself.</p></div>';
      } else if (d.state === 'served') {
        h = '<div class="status"><div class="big" style="font-size:28px">Thanks for coming in!</div><p class="note">You\\'ve been seen. See you next time.</p></div>';
      } else {
        h = '<div class="status"><div class="big" style="font-size:26px">You\\'re no longer in line</div><p class="note">If this is a mistake, please ask at the front desk.</p></div>';
      }
      if (d.rows && d.rows.length) {
        h += '<ol>' + d.rows.map(function (r) {
          return '<li class="' + (r.you ? 'you' : '') + '"><span class="n">#' + r.position + '</span><span class="who">' + esc(r.you ? 'You' : r.name) + '</span>' + (r.up ? '<span class="tag">Up now</span>' : '') + '</li>';
        }).join('') + '</ol>';
      }
      v.innerHTML = h;
      document.getElementById('updated').textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
    function load() {
      fetch(URL_DATA, { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (!d) return;
        render(d);
        if (d.state === 'waiting' || d.state === 'up') setTimeout(load, REFRESH);
      }).catch(function () { setTimeout(load, REFRESH * 2); });
    }
    load();
  </script>
</body>
</html>`;
}

// "Hi Alex, you're #3 in line at Fade Room. See your place live: <link> We'll text you when it's your turn."
function joinedMessage({ customerName, businessName, position, url }) {
  const first = shortName(customerName).split(' ')[0];
  return `Hi ${first}, you're #${position} in line at ${businessName}. See your place live: ${url} We'll text you when it's your turn.`;
}

module.exports = { shortName, queueView, page, joinedMessage, REFRESH_SECONDS };
