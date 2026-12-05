'use strict';

const log = require('../../server/log');

test('production lines are one JSON object with level, message and stack', () => {
  const err = new Error('boom');
  const parsed = JSON.parse(log._line('error', ['❌ Webhook error:', err.message, { id: 7 }, err]));
  expect(parsed.level).toBe('error');
  expect(parsed.msg).toContain('❌ Webhook error: boom { id: 7 }');
  expect(parsed.stack).toContain('Error: boom');
  expect(log._line('info', ['a\nb'])).not.toContain('\n'); // never split over lines
});

test('outside production, arguments go to console unchanged', () => {
  const spy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  log.warn('x', 1);
  expect(spy).toHaveBeenCalledWith('x', 1);
  spy.mockRestore();
});
