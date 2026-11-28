'use strict';

const request = require('supertest');
const express = require('express');

function load() {
  jest.resetModules();
  return require('../../server/security');
}

afterEach(() => {
  delete process.env.VAPI_WEBHOOK_SECRET;
  delete process.env.VAPI_WEBHOOK_ENFORCE;
});

describe('vapiWebhookAuth', () => {
  function app() {
    const s = load();
    const a = express();
    a.use(express.json());
    a.post('/webhook/booking', s.vapiWebhookAuth(), (req, res) => res.json({ ok: true }));
    return a;
  }
  const body = { message: { type: 'tool-calls' } };

  test('no secret configured: everything passes (unchanged behaviour)', async () => {
    const res = await request(app()).post('/webhook/booking').send(body);
    expect(res.status).toBe(200);
  });

  test('secret set but not enforced: missing secret is let through (rollout)', async () => {
    process.env.VAPI_WEBHOOK_SECRET = 's3cret-value';
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await request(app()).post('/webhook/booking').send(body);
    expect(res.status).toBe(200);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test('enforced: wrong or missing secret is refused, right one passes', async () => {
    process.env.VAPI_WEBHOOK_SECRET = 's3cret-value';
    process.env.VAPI_WEBHOOK_ENFORCE = 'true';
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const a = app();
    expect((await request(a).post('/webhook/booking').send(body)).status).toBe(401);
    expect((await request(a).post('/webhook/booking').set('x-bimbly-webhook-secret', 'wrong').send(body)).status).toBe(401);
    expect((await request(a).post('/webhook/booking').set('x-bimbly-webhook-secret', 's3cret-value').send(body)).status).toBe(200);
    warn.mockRestore();
  });

  test('a trailing newline pasted into the setting still matches', async () => {
    process.env.VAPI_WEBHOOK_SECRET = 's3cret-value\n';
    process.env.VAPI_WEBHOOK_ENFORCE = 'true';
    const res = await request(app()).post('/webhook/booking').set('x-bimbly-webhook-secret', 's3cret-value').send(body);
    expect(res.status).toBe(200);
  });
});

describe('rate limits', () => {
  test('login: 11th attempt in 15 minutes from one IP is refused; GETs are not counted', async () => {
    const s = load();
    const a = express();
    s.mountLimiters(a);
    a.get('/auth/login', (req, res) => res.send('page'));
    a.post('/auth/login', (req, res) => res.status(401).json({ error: 'Invalid email or password' }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 20; i++) expect((await request(a).get('/auth/login')).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await request(a).post('/auth/login')).status).toBe(401);
    const blocked = await request(a).post('/auth/login');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/too many/i);
    // A different visitor (Cloudflare header) is not affected
    expect((await request(a).post('/auth/login').set('cf-connecting-ip', '203.0.113.9')).status).toBe(401);
    warn.mockRestore();
  });

  test('booking page: availability lookups are never limited', async () => {
    const s = load();
    const a = express();
    s.mountLimiters(a);
    a.get('/api/book/:id/availability', (req, res) => res.json({ slots: [] }));
    for (let i = 0; i < 40; i++) expect((await request(a).get('/api/book/x/availability')).status).toBe(200);
  });
});

describe('securityHeaders', () => {
  test('sets the standard headers and hides Express', async () => {
    const s = load();
    const a = express();
    a.use(s.securityHeaders());
    a.get('/', (req, res) => res.send('ok'));
    const res = await request(a).get('/');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=/);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('HTML helpers', () => {
  test('escapeHtml', () => {
    const { escapeHtml } = load();
    expect(escapeHtml('<b>"Tom\'s" & co</b>')).toBe('&lt;b&gt;&quot;Tom&#39;s&quot; &amp; co&lt;/b&gt;');
    expect(escapeHtml(null)).toBe('');
  });

  test('jsonForScript cannot close the script tag', () => {
    const { jsonForScript } = load();
    const out = jsonForScript({ businessName: '</script><script>alert(1)</script>' });
    expect(out).not.toMatch(/<\/script>/i);
    expect(JSON.parse(out).businessName).toBe('</script><script>alert(1)</script>');
  });
});
