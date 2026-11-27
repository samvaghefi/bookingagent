'use strict';

const {
  format12h,
  formatBusinessHours,
  formatServices,
  getTimezoneInfo,
  formatTeamMembers,
  spokenDuration,
  spokenPrice,
} = require('../../server/vapiHelpers');

describe('format12h', () => {
  test('midnight 00:00 → 12AM',  () => expect(format12h('00:00')).toBe('12AM'));
  test('noon 12:00 → 12PM',      () => expect(format12h('12:00')).toBe('12PM'));
  test('09:00 → 9AM',            () => expect(format12h('09:00')).toBe('9AM'));
  test('18:00 → 6PM',            () => expect(format12h('18:00')).toBe('6PM'));
  test('13:30 → 1:30PM',         () => expect(format12h('13:30')).toBe('1:30PM'));
  test('09:30 → 9:30AM',         () => expect(format12h('09:30')).toBe('9:30AM'));
});

describe('formatBusinessHours', () => {
  test('null → not configured', () => {
    expect(formatBusinessHours(null)).toBe('(Hours not configured yet)');
  });

  test('empty object → not configured', () => {
    expect(formatBusinessHours({})).toBe('(Hours not configured yet)');
  });

  test('closed day shows Closed', () => {
    expect(formatBusinessHours({
      monday: { open: '09:00', close: '18:00', closed: true },
    })).toBe('- Monday: Closed');
  });

  test('open day shows hours', () => {
    expect(formatBusinessHours({
      tuesday: { open: '09:00', close: '18:00', closed: false },
    })).toBe('- Tuesday: 9AM – 6PM');
  });

  test('days output in Mon→Sun order regardless of object key order', () => {
    expect(formatBusinessHours({
      friday:  { open: '10:00', close: '19:00', closed: false },
      monday:  { open: '09:00', close: '18:00', closed: false },
    })).toBe('- Monday: 9AM – 6PM\n- Friday: 10AM – 7PM');
  });

  test('open/closed mix', () => {
    expect(formatBusinessHours({
      monday:   { open: '09:00', close: '18:00', closed: false },
      saturday: { open: '10:00', close: '16:00', closed: false },
      sunday:   { open: '09:00', close: '18:00', closed: true  },
    })).toBe('- Monday: 9AM – 6PM\n- Saturday: 10AM – 4PM\n- Sunday: Closed');
  });
});

describe('formatServices (names only; prices and lengths come from lookupService)', () => {
  test('null → not configured', () => {
    expect(formatServices(null)).toBe('(No services configured yet)');
  });

  test('empty array → not configured', () => {
    expect(formatServices([])).toBe('(No services configured yet)');
  });

  test('lists names without price, length or description', () => {
    const result = formatServices([
      { name: "Men's Haircut", price: 35, duration_minutes: 30 },
      { name: 'Beard Trim', price: 20, duration_minutes: 20, description: 'Includes hot towel' },
    ]);
    expect(result).toBe("- Men's Haircut\n- Beard Trim");
    expect(result).not.toMatch(/dollar|minute|min\b|\d/);
  });

  test('skips entries with no name and inactive services', () => {
    expect(formatServices([{ name: 'Cut' }, { price: 20 }, { name: 'Old', is_active: false }])).toBe('- Cut');
  });
});

describe('spokenDuration', () => {
  test.each([
    [15, 'fifteen minutes'],
    [45, 'forty-five minutes'],
    [60, 'one hour'],
    [90, 'one hour and thirty minutes'],
    [120, 'two hours'],
    [150, 'two hours and thirty minutes'],
    [61, 'one hour and one minute'],
  ])('%i → %s', (min, words) => expect(spokenDuration(min)).toBe(words));

  test('never abbreviates', () => {
    for (let m = 5; m <= 300; m += 5) expect(spokenDuration(m)).not.toMatch(/\bmins?\b|\bhrs?\b/);
  });

  test('missing or zero → empty', () => {
    expect(spokenDuration(null)).toBe('');
    expect(spokenDuration(0)).toBe('');
  });
});

describe('spokenPrice', () => {
  test.each([
    [68, 'sixty-eight dollars'],
    ['105.00', 'one hundred five dollars'],
    [450, 'four hundred fifty dollars'],
    [1, 'one dollar'],
    [12.5, 'twelve dollars and fifty cents'],
    [0, 'free'],
  ])('%p → %s', (price, words) => expect(spokenPrice(price)).toBe(words));

  test('missing → empty', () => expect(spokenPrice(null)).toBe(''));
});

describe('getTimezoneInfo', () => {
  test('America/Toronto → Eastern Time (ET)', () => {
    const info = getTimezoneInfo('America/Toronto');
    expect(info.label).toBe('Eastern Time (ET)');
    expect(info.location).toBe('Toronto, Canada');
  });

  test('America/Vancouver → Pacific Time (PT)', () => {
    const info = getTimezoneInfo('America/Vancouver');
    expect(info.label).toBe('Pacific Time (PT)');
  });

  test('America/Edmonton → Mountain Time (MT)', () => {
    expect(getTimezoneInfo('America/Edmonton').label).toBe('Mountain Time (MT)');
  });

  test('America/Winnipeg → Central Time (CT)', () => {
    expect(getTimezoneInfo('America/Winnipeg').label).toBe('Central Time (CT)');
  });

  test('America/Halifax → Atlantic Time (AT)', () => {
    expect(getTimezoneInfo('America/Halifax').label).toBe('Atlantic Time (AT)');
  });

  test('unknown timezone falls back gracefully', () => {
    const info = getTimezoneInfo('America/Unknown');
    expect(info.label).toBe('America/Unknown');
    expect(info.location).toBe('Canada');
  });
});

describe('formatTeamMembers', () => {
  test('null → not configured', () => {
    expect(formatTeamMembers(null)).toBe('(No team members configured yet)');
  });

  test('empty array → not configured', () => {
    expect(formatTeamMembers([])).toBe('(No team members configured yet)');
  });

  test('legacy string array → name-only bullets', () => {
    expect(formatTeamMembers(['Sam', 'Alex'])).toBe('- Sam\n- Alex');
  });

  test('object with role → name (role)', () => {
    expect(formatTeamMembers([{ name: 'Sam', role: 'Barber', calendarId: '' }])).toBe('- Sam (Barber)');
  });

  test('object without role → name only', () => {
    expect(formatTeamMembers([{ name: 'Sam', calendarId: '' }])).toBe('- Sam');
  });

  test('object with empty role → name only', () => {
    expect(formatTeamMembers([{ name: 'Sam', role: '' }])).toBe('- Sam');
  });

  test('multiple members separated by newlines', () => {
    const result = formatTeamMembers([
      { name: 'Sam', role: 'Barber', calendarId: '' },
      { name: 'Alex', role: 'Apprentice', calendarId: '' },
    ]);
    expect(result).toBe('- Sam (Barber)\n- Alex (Apprentice)');
  });

  test('mixed legacy and object format', () => {
    const result = formatTeamMembers(['Sam', { name: 'Alex', role: 'Stylist' }]);
    expect(result).toBe('- Sam\n- Alex (Stylist)');
  });

  test('skips entries with no name', () => {
    expect(formatTeamMembers([{ name: 'Sam', role: 'Barber' }, { role: 'Manager' }])).toBe('- Sam (Barber)');
  });
});

describe('system prompt placeholder substitution', () => {
  test('{{businessName}} is replaced, no placeholder remains', () => {
    const result = 'You are an assistant for {{businessName}}.'.replace(/\{\{businessName\}\}/g, "Sam's Barbershop");
    expect(result).toContain("Sam's Barbershop");
    expect(result).not.toContain('{{businessName}}');
  });

  test('{{currentDateTime}} becomes Vapi\'s "now" variable in the shop time zone', () => {
    // Vapi has no {{currentDateTime}} variable (it rendered blank); {{"now" | date}} is filled on every call
    const { buildSystemPrompt } = require('../../server/vapiService');
    const prompt = buildSystemPrompt({ name: "Sam's Barbershop", timezone: 'America/Vancouver', business_hours: {} });
    expect(prompt).not.toContain('{{currentDateTime}}');
    expect(prompt).toContain('{{"now" | date: "%A, %B %-d, %Y, %-I:%M %p", "America/Vancouver"}}');
  });

  test('{{teamMembers}} is replaced, no placeholder remains', () => {
    const members = [{ name: 'Sam', role: 'Barber', calendarId: '' }];
    const result = 'TEAM MEMBERS:\n{{teamMembers}}'.replace(/\{\{teamMembers\}\}/g, formatTeamMembers(members));
    expect(result).toContain('Sam (Barber)');
    expect(result).not.toContain('{{teamMembers}}');
  });
});
