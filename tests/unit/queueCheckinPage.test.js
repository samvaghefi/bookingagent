'use strict';

// Walk-in check-in form: services from the menu (several, required), team member optional
// and only someone who does every service picked; the shop's logo at the top.

jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
const { checkinInput, formData, page } = require('../../server/queueCheckinPage');

const services = [
  { name: "Women's Cut – Senior Stylist", category: 'Hair', subcategory: "Women's Cut", staff_roles: ['Senior Stylist'] },
  { name: "Women's Cut – Stylist", category: 'Hair', subcategory: "Women's Cut", staff_roles: ['Stylist'] },
  { name: 'Blowout', category: 'Hair' },
  { name: 'Old Service', is_active: false },
];
const team = [
  { name: 'Priya Shah', role: 'Senior Stylist' },
  { name: 'Aiden Clarke', role: 'Stylist' },
];
const base = { customerName: 'Alex Morgan', customerPhone: '416 555 0123' };

test('a service is required when the shop has a menu', () => {
  expect(checkinInput({ ...base, services: [] }, services, team).error).toMatch(/at least one service/);
  expect(checkinInput(base, services, team).error).toMatch(/at least one service/);
});

test('several services are joined like bookings, using the menu names', () => {
  const r = checkinInput({ ...base, services: ["women's cut – stylist", 'Blowout'] }, services, team);
  expect(r.value).toEqual({ customerName: 'Alex Morgan', customerPhone: '416 555 0123', service: "Women's Cut – Stylist + Blowout", preferredBarber: null });
});

test('services not on the menu (or switched off) are refused', () => {
  expect(checkinInput({ ...base, services: ['Haircut'] }, services, team).error).toMatch(/from the list/);
  expect(checkinInput({ ...base, services: ['Old Service'] }, services, team).error).toMatch(/from the list/);
});

test('team member is optional, must be on the team, and must do the services', () => {
  expect(checkinInput({ ...base, services: ['Blowout'], preferredBarber: '' }, services, team).value.preferredBarber).toBeNull();
  expect(checkinInput({ ...base, services: ['Blowout'], preferredBarber: 'aiden clarke' }, services, team).value.preferredBarber).toBe('Aiden Clarke');
  expect(checkinInput({ ...base, services: ['Blowout'], preferredBarber: 'Marco' }, services, team).error).toMatch(/from the list/);
  expect(checkinInput({ ...base, services: ["Women's Cut – Senior Stylist"], preferredBarber: 'Aiden Clarke' }, services, team).error).toMatch(/doesn't do every service/);
});

test('a shop with no menu needs no service', () => {
  expect(checkinInput(base, [], team).value.service).toBeNull();
});

test('name and a full phone number are required', () => {
  expect(checkinInput({ customerPhone: '4165550123', services: ['Blowout'] }, services, team).error).toMatch(/required/);
  expect(checkinInput({ ...base, customerPhone: '555', services: ['Blowout'] }, services, team).error).toMatch(/full phone/);
});

test('form data: grouped menu without switched-off services, who-does-what rules, team', () => {
  const d = formData(services, { team_members: team });
  expect(d.groups).toEqual([{ name: 'Hair', services: ['Blowout', "Women's Cut – Senior Stylist", "Women's Cut – Stylist"] }].map(g => ({ ...g, services: expect.arrayContaining(g.services) })));
  expect(JSON.stringify(d.groups)).not.toContain('Old Service');
  expect(d.rules["Women's Cut – Stylist"]).toEqual({ roles: ['Stylist'], people: [] });
  expect(d.team).toEqual([{ name: 'Priya Shah', role: 'Senior Stylist' }, { name: 'Aiden Clarke', role: 'Stylist' }]);
});

test('page: logo, escaped shop name, service picker and optional team dropdown', () => {
  const html = page({ name: 'Fade <Room>', logo_url: 'https://x/logo.png', team_members: team }, services, '/q/abc');
  expect(html).toContain('<img class="logo" src="https://x/logo.png"');
  expect(html).toContain('Fade &lt;Room&gt;');
  expect(html).toContain('id="svcBtn"');
  expect(html).toContain('<select id="barber"><option value="">No preference</option>');
  expect(html).toContain('(optional)');
  const bare = page({ name: 'Solo Shop' }, [], '/q/abc');
  expect(bare).not.toContain('id="svcBtn"');
  expect(bare).not.toContain('class="logo"');
});
