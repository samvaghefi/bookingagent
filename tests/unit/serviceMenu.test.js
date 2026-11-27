'use strict';

const { buildMenu, sortServices, optionLabel, cleanLabel } = require('../../server/serviceMenu');

const svc = (name, category, subcategory, sort_order) => ({ id: name, name, category, subcategory, sort_order });

const MENU = [
  svc("Women's Cut & Finish – Stylist", 'Cut & Finish', "Women's Cut & Finish", 1),
  svc("Women's Cut & Finish – Senior Stylist", 'Cut & Finish', "Women's Cut & Finish", 2),
  svc('Cleanse and Finish', 'Cut & Finish', 'Cleanse and Finish', 3),
  svc('Cleanse and Finish – Creative Director', 'Cut & Finish', 'Cleanse and Finish', 4),
  svc('Balayage', 'Colour', null, 6),
  svc('Permanent Colour – Full Head', 'Colour', 'Permanent Colour', 5),
  svc('Gift card', null, null, null),
];

describe('optionLabel', () => {
  test('strips the sub-category from the name', () => {
    expect(optionLabel(MENU[1])).toBe('Senior Stylist');
  });
  test('a name that is just the sub-category reads "Standard"', () => {
    expect(optionLabel(MENU[2])).toBe('Standard');
  });
  test('names that do not start with the sub-category stay whole', () => {
    expect(optionLabel(svc('Balayage', 'Colour', 'Lightening'))).toBe('Balayage');
  });
  test('no sub-category: full name', () => expect(optionLabel(MENU[4])).toBe('Balayage'));
});

describe('sortServices', () => {
  test('by sort_order, then name; missing order last', () => {
    expect(sortServices([svc('B'), svc('A'), svc('Z', null, null, 1)]).map(s => s.name)).toEqual(['Z', 'A', 'B']);
  });
});

describe('buildMenu', () => {
  test('groups by category in menu order, uncategorized last as "Other services"', () => {
    const m = buildMenu(MENU);
    expect(m.categorized).toBe(true);
    expect(m.categories.map(c => [c.name, c.count])).toEqual([['Cut & Finish', 4], ['Colour', 2], ['Other services', 1]]);
  });

  test('sub-categories hold their options with short labels', () => {
    const cut = buildMenu(MENU).categories[0];
    expect(cut.entries.map(e => e.type === 'group' ? e.name : e.label)).toEqual(["Women's Cut & Finish", 'Cleanse and Finish']);
    expect(cut.entries[0].services.map(x => x.label)).toEqual(['Stylist', 'Senior Stylist']);
    expect(cut.entries[1].services.map(x => x.label)).toEqual(['Standard', 'Creative Director']);
  });

  test('a sub-category with one service shows as that service', () => {
    const colour = buildMenu(MENU).categories[1];
    expect(colour.entries.map(e => [e.type, e.label])).toEqual([['service', 'Permanent Colour – Full Head'], ['service', 'Balayage']]);
  });

  test('no categories at all: one unnamed group, like before', () => {
    const m = buildMenu([svc('Cut'), svc('Beard Trim')]);
    expect(m.categorized).toBe(false);
    expect(m.categories).toHaveLength(1);
    expect(m.categories[0].name).toBe('');
    expect(m.categories[0].entries.map(e => e.label)).toEqual(['Beard Trim', 'Cut']);
  });

  test('category names are matched after trimming', () => {
    const m = buildMenu([svc('A', ' Colour '), svc('B', 'Colour')]);
    expect(m.categories).toHaveLength(1);
  });
});

describe('cleanLabel', () => {
  test('trims, collapses spaces, empty → null', () => {
    expect(cleanLabel('  Cut   &  Finish ')).toBe('Cut & Finish');
    expect(cleanLabel('   ')).toBeNull();
    expect(cleanLabel(undefined)).toBeNull();
  });
});
