'use strict';

/**
 * Walk-in check-in form (GET /q/:businessId, opened from the shop's QR code).
 *
 * Changed 2026-12-04 at the user's request: the shop's logo at the top; services picked
 * from the shop's menu in a dropdown with several allowed (required); team member picked
 * from a dropdown (optional, "No preference"), listing only people who do every service
 * picked (same rule as availabilityService.eligibleMembers). A shop with no services on
 * its menu gets no service field. The server checks it all again (checkinInput).
 */

const { escapeHtml, jsonForScript } = require('./security');
const { buildMenu, sortServices } = require('./serviceMenu');
const { eligibleMembers, normalizeMembers } = require('./availabilityService');

const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * Pure. Checks a check-in against the shop's menu and team.
 * body: { customerName, customerPhone, services: [names], preferredBarber }
 * Returns { error } or { value: { customerName, customerPhone, service, preferredBarber } }
 * (service = the menu names joined with " + ", as bookings store several services).
 */
function checkinInput(body, services, members) {
  const customerName = String(body.customerName || '').trim().slice(0, 100);
  const customerPhone = String(body.customerPhone || '').trim().slice(0, 30);
  if (!customerName || !customerPhone) return { error: 'Name and phone are required.' };
  if (String(customerPhone).replace(/\D/g, '').length < 10) return { error: 'Please enter a full phone number.' };

  const menu = (services || []).filter(s => s && s.name && s.is_active !== false);
  const picked = [...new Set((Array.isArray(body.services) ? body.services : []).map(String))];
  let service = null;
  if (menu.length) {
    if (!picked.length) return { error: 'Please pick at least one service.' };
    const names = [];
    for (const p of picked) {
      const found = menu.find(s => same(s.name, p));
      if (!found) return { error: 'Please pick services from the list.' };
      names.push(found.name);
    }
    service = names.join(' + ');
  }

  let preferredBarber = null;
  const wanted = String(body.preferredBarber || '').trim();
  if (wanted) {
    const member = (members || []).find(m => same(m.name, wanted));
    if (!member) return { error: 'Please pick a team member from the list.' };
    const allowed = service ? eligibleMembers(menu, service, members) : null; // null = anyone
    if (allowed && !allowed.some(n => same(n, member.name))) return { error: `${member.name} doesn't do every service you picked. Please pick someone else or "No preference".` };
    preferredBarber = member.name;
  }
  return { value: { customerName, customerPhone, service, preferredBarber } };
}

// What the form's script needs: menu groups, and who may do each service
function formData(services, business) {
  const menu = sortServices((services || []).filter(s => s && s.name && s.is_active !== false));
  const groups = buildMenu(menu).categories.map(c => ({
    name: c.name,
    services: c.entries.flatMap(e => (e.type === 'group' ? e.services.map(x => x.service.name) : [e.service.name])),
  }));
  const rules = {};
  for (const s of menu) {
    const roles = (s.staff_roles || []).filter(Boolean);
    const people = (s.staff_members || []).filter(Boolean);
    if (roles.length || people.length) rules[s.name] = { roles, people };
  }
  const team = normalizeMembers(business || {}).map(m => ({ name: m.name, role: m.role || '' }));
  return { groups, rules, team };
}

function page(business, services, postUrl) {
  const name = escapeHtml(business.name || '');
  const logo = business.logo_url ? `<img class="logo" src="${escapeHtml(business.logo_url)}" alt="">` : '';
  const address = business.address ? `<p class="addr">${escapeHtml(business.address)}</p>` : '';
  const data = formData(services, business);
  const hasMenu = data.groups.some(g => g.services.length);
  const hasTeam = data.team.length > 1; // a one-person shop: nobody to choose between
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Join the line · ${name}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #f6f5f2; color: #1c1b19; min-height: 100vh; padding: 20px 16px 32px; }
    .wrap { max-width: 440px; margin: 0 auto; }
    header { text-align: center; margin-bottom: 18px; }
    .logo { max-height: 56px; max-width: 180px; margin-bottom: 10px; object-fit: contain; }
    h1 { font-size: 20px; font-weight: 700; }
    .addr { font-size: 13px; color: #6b6760; margin-top: 4px; }
    .card { background: #fff; border-radius: 14px; padding: 22px 20px; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
    h2 { font-size: 18px; margin-bottom: 4px; }
    .sub { font-size: 14px; color: #6b6760; margin-bottom: 8px; }
    label, .lbl { display: block; font-size: 13px; font-weight: 600; color: #3d3a35; margin: 16px 0 6px; }
    .opt { font-weight: 400; color: #8a857c; }
    input, select, .picker { width: 100%; padding: 11px 12px; border: 1px solid #d6d2ca; border-radius: 10px; font-size: 16px; color: #1c1b19; background: #fff; font-family: inherit; }
    select { appearance: none; background-image: linear-gradient(45deg, transparent 50%, #6b6760 50%), linear-gradient(135deg, #6b6760 50%, transparent 50%); background-position: calc(100% - 18px) 50%, calc(100% - 13px) 50%; background-size: 5px 5px; background-repeat: no-repeat; }
    .picker { text-align: left; cursor: pointer; position: relative; padding-right: 34px; min-height: 46px; }
    .picker::after { content: ''; position: absolute; right: 14px; top: 50%; width: 7px; height: 7px; border-right: 2px solid #6b6760; border-bottom: 2px solid #6b6760; transform: translateY(-70%) rotate(45deg); }
    .picker.open::after { transform: translateY(-20%) rotate(-135deg); }
    .picker .ph { color: #8a857c; }
    .list { display: none; border: 1px solid #d6d2ca; border-radius: 10px; margin-top: 6px; max-height: 320px; overflow-y: auto; }
    .list.open { display: block; }
    .cat { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: #8a857c; padding: 10px 12px 4px; background: #faf9f6; }
    .item { display: flex; align-items: center; gap: 10px; margin: 0; font-weight: 400; color: #1c1b19; padding: 11px 12px; border-top: 1px solid #f1efea; font-size: 15px; cursor: pointer; }
    .item input { width: 18px; height: 18px; flex: none; accent-color: #1c1b19; }
    .done { display: block; width: 100%; padding: 10px; border: 0; border-top: 1px solid #ece9e3; background: #faf9f6; font-weight: 600; font-size: 15px; cursor: pointer; border-radius: 0 0 10px 10px; }
    .hint { font-size: 12px; color: #8a857c; margin-top: 6px; }
    .err { color: #b42318; font-size: 14px; margin-top: 14px; display: none; }
    button.go { margin-top: 22px; width: 100%; padding: 14px; background: #1c1b19; color: #fff; font-size: 16px; font-weight: 700; border: none; border-radius: 10px; cursor: pointer; }
    button.go:disabled { opacity: .6; }
    footer { text-align: center; font-size: 12px; color: #8a857c; margin-top: 26px; }
    footer a { color: inherit; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>${logo}<h1>${name}</h1>${address}</header>
    <div class="card">
      <h2>Join the line</h2>
      <p class="sub">Walk-in waitlist. We'll text you when it's your turn.</p>
      <form id="joinForm" novalidate>
        <label for="name">Your name</label>
        <input type="text" id="name" autocomplete="name" placeholder="e.g. Alex Morgan" required>
        <label for="phone">Phone number</label>
        <input type="tel" id="phone" autocomplete="tel" placeholder="(416) 555-0000" required>
        ${hasMenu ? `<span class="lbl" id="svcLbl">Service</span>
        <button type="button" class="picker" id="svcBtn" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="svcLbl"><span class="ph">Choose one or more</span></button>
        <div class="list" id="svcList" role="listbox" aria-multiselectable="true"></div>` : ''}
        ${hasTeam ? `<label for="barber">Team member <span class="opt">(optional)</span></label>
        <select id="barber"><option value="">No preference</option></select>
        <p class="hint" id="teamHint"></p>` : ''}
        <p class="err" id="err" role="alert"></p>
        <button type="submit" class="go" id="submitBtn">Join the line</button>
      </form>
    </div>
    <footer>Powered by <a href="https://bimblyai.com" target="_blank" rel="noopener">Bimbly</a></footer>
  </div>
  <script>
    var DATA = ${jsonForScript(data)};
    var POST_URL = ${jsonForScript(postUrl)};
    var HAS_MENU = ${hasMenu ? 'true' : 'false'};
    var picked = [];
    function norm(s) { return String(s || '').trim().toLowerCase(); }
    function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

    // Who does every picked service (a rule that matches nobody is ignored, as on the server)
    function eligible() {
      var allowed = null;
      picked.forEach(function (svc) {
        var r = DATA.rules[svc]; if (!r) return;
        var ok = DATA.team.filter(function (m) { return r.roles.map(norm).indexOf(norm(m.role)) >= 0 || r.people.map(norm).indexOf(norm(m.name)) >= 0; }).map(function (m) { return m.name; });
        if (!ok.length) return;
        allowed = allowed ? allowed.filter(function (n) { return ok.indexOf(n) >= 0; }) : ok;
      });
      return allowed ? DATA.team.filter(function (m) { return allowed.indexOf(m.name) >= 0; }) : DATA.team;
    }
    function fillTeam() {
      var sel = document.getElementById('barber'); if (!sel) return;
      var keep = sel.value, list = eligible();
      sel.innerHTML = '<option value="">No preference</option>' + list.map(function (m) {
        return '<option value="' + esc(m.name) + '">' + esc(m.name) + (m.role ? ' (' + esc(m.role) + ')' : '') + '</option>';
      }).join('');
      sel.value = list.some(function (m) { return m.name === keep; }) ? keep : '';
      document.getElementById('teamHint').textContent = picked.length && list.length < DATA.team.length ? 'Showing who does ' + (picked.length > 1 ? 'all of these services' : 'this service') + '.' : '';
    }
    function showPicked() {
      var btn = document.getElementById('svcBtn');
      btn.innerHTML = picked.length ? esc(picked.join(', ')) : '<span class="ph">Choose one or more</span>';
      fillTeam();
    }
    if (HAS_MENU) {
      var list = document.getElementById('svcList'), btn = document.getElementById('svcBtn'), i = 0;
      list.innerHTML = DATA.groups.map(function (g) {
        return (g.name ? '<div class="cat">' + esc(g.name) + '</div>' : '') + g.services.map(function (s) {
          var id = 'svc' + (i++);
          return '<label class="item" for="' + id + '"><input type="checkbox" id="' + id + '" value="' + esc(s) + '">' + esc(s) + '</label>';
        }).join('');
      }).join('') + '<button type="button" class="done" id="svcDone">Done</button>';
      function toggle(open) { list.classList.toggle('open', open); btn.classList.toggle('open', open); btn.setAttribute('aria-expanded', open ? 'true' : 'false'); }
      btn.addEventListener('click', function () { toggle(!list.classList.contains('open')); });
      document.getElementById('svcDone').addEventListener('click', function () { toggle(false); });
      list.addEventListener('change', function () {
        picked = Array.prototype.slice.call(list.querySelectorAll('input:checked')).map(function (x) { return x.value; });
        showPicked();
        if (picked.length) document.getElementById('err').style.display = 'none';
      });
    }
    fillTeam();

    document.getElementById('joinForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var err = document.getElementById('err'), go = document.getElementById('submitBtn');
      function fail(msg) { err.textContent = msg; err.style.display = 'block'; go.disabled = false; go.textContent = 'Join the line'; }
      err.style.display = 'none';
      var name = document.getElementById('name').value.trim(), phone = document.getElementById('phone').value.trim();
      if (!name) return fail('Please enter your name.');
      if (phone.replace(/\\D/g, '').length < 10) return fail('Please enter your full phone number.');
      if (HAS_MENU && !picked.length) return fail('Please pick at least one service.');
      var sel = document.getElementById('barber');
      go.disabled = true; go.textContent = 'Joining…';
      fetch(POST_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerName: name, customerPhone: phone, services: picked, preferredBarber: sel ? sel.value : '' }),
      }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); }).then(function (x) {
        if (!x.ok) return fail(x.d.error || 'Something went wrong. Please ask at the front desk.');
        if (x.d.statusUrl) { window.location.href = x.d.statusUrl; return; }
        document.querySelector('.card').innerHTML = '<h2>You\\'re in line!</h2><p class="sub">You are #' + x.d.position + '. We\\'ll text you when it\\'s your turn.</p>';
      }).catch(function () { fail('Network error. Please try again.'); });
    });
  </script>
</body>
</html>`;
}

module.exports = { checkinInput, formData, page };
