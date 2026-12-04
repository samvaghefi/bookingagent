'use strict';

// Every assistant is cloned from Sams Barbershop's. The greeting must be the
// shop's own, never the template's.

const TEMPLATE = {
  id: 'f7e41498-1d7b-4297-866f-c070c0bdd92e', orgId: 'org', createdAt: 'x', updatedAt: 'x',
  name: 'Sams Barbershop Receptionist',
  firstMessage: 'Hello! Thank you for calling Sams Barbershop. How can I help you today?',
  model: { provider: 'openai', model: 'gpt', toolIds: ['97f86d72-3fc7-44bd-82f1-9b76b270023e', 'tool_other'], messages: [{ role: 'system', content: 'old' }] },
};

function load() {
  jest.resetModules();
  jest.doMock('axios', () => ({
    get: jest.fn(url => Promise.resolve({ data: url.includes('/tool') ? [{ id: '97f86d72-3fc7-44bd-82f1-9b76b270023e', function: { name: 'bookAppointment' } }, { id: 'tool_avail', function: { name: 'checkAvailability' } }, { id: 'tool_service', function: { name: 'lookupService' } }, { id: 'tool_caller', function: { name: 'saveCallerDetails' } }, { id: 'tool_booking', function: { name: 'bookAppointment' } }, { id: 'tool_identify', function: { name: 'identifyCaller' } }] : TEMPLATE })),
    post: jest.fn().mockResolvedValue({ data: { id: 'asst_new' } }),
    patch: jest.fn().mockResolvedValue({ data: {} }),
  }));
  process.env.VAPI_API_KEY = 'vapi_test';
  delete process.env.VAPI_AVAILABILITY_TOOL_ID;
  delete process.env.VAPI_SERVICE_TOOL_ID;
  delete process.env.VAPI_CALLER_TOOL_ID;
  delete process.env.VAPI_BOOKING_TOOL_ID;
  delete process.env.VAPI_IDENTIFY_TOOL_ID;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  return { axios: require('axios'), vapi: require('../../server/vapiService') };
}

const NAIL = { name: "Sam's Nail Salon", timezone: 'America/Toronto', business_hours: {}, vapi_assistant_id: 'asst_nail' };

test('a new assistant greets with the new shop\'s name', async () => {
  const { axios, vapi } = load();
  await vapi.createVapiAssistant(NAIL);
  const body = axios.post.mock.calls.find(c => c[0].endsWith('/assistant'))[1];
  expect(body.firstMessage).toBe("Hello! Thank you for calling Sam's Nail Salon. How can I help you today?");
  expect(body.name).toBe("Sam's Nail Salon Receptionist");
  expect(JSON.stringify(body)).not.toMatch(/Sams Barbershop/);
  // the old hand-made bookAppointment is swapped for the code-made one; other tools are kept
  expect(body.model.toolIds).toEqual(['tool_other', 'tool_avail', 'tool_service', 'tool_caller', 'tool_booking']);
});

test('updating an assistant resets the greeting to the current shop name (e.g. after a rename)', async () => {
  const { axios, vapi } = load();
  await vapi.rebuildAndPatchVapiPrompt(NAIL, []);
  const [, body] = axios.patch.mock.calls[0];
  expect(body.firstMessage).toBe("Hello! Thank you for calling Sam's Nail Salon. How can I help you today?");
  expect(body.name).toBe("Sam's Nail Salon Receptionist");
});

test('long shop names keep the assistant name within Vapi\'s 40-character limit', () => {
  const { vapi } = load();
  expect(vapi.greetingFor({ name: 'A Very Long Shop Name For Testing Purposes Inc' })).toContain('A Very Long Shop Name For Testing Purposes Inc');
});

// Vapi's default output cap (250 tokens) cut bookAppointment off mid-arguments, so it
// arrived as {}. New and synced assistants get room for a spoken line plus the full call.
test('new and synced assistants get a model output cap big enough for bookAppointment', async () => {
  const { axios, vapi } = load();
  await vapi.createVapiAssistant(NAIL);
  const created = axios.post.mock.calls.find(c => c[0].endsWith('/assistant'))[1];
  expect(created.model.maxTokens).toBe(vapi.MODEL_MAX_TOKENS);
  expect(vapi.MODEL_MAX_TOKENS).toBeGreaterThanOrEqual(1000);
  await vapi.rebuildAndPatchVapiPrompt(NAIL, []);
  const [, patched] = axios.patch.mock.calls[0];
  expect(patched.model.maxTokens).toBe(vapi.MODEL_MAX_TOKENS);
});

test('a higher cap already set on an assistant is kept', async () => {
  const { vapi } = load();
  expect((await vapi.withCallTools({ maxTokens: 4000, toolIds: [] })).maxTokens).toBe(4000);
  expect((await vapi.withCallTools({ maxTokens: 250, toolIds: [] })).maxTokens).toBe(vapi.MODEL_MAX_TOKENS);
});

// Without endCall the AI could not hang up, so calls ran on (and were billed) after goodbye.
test('new and synced assistants can hang up and time out on silence', async () => {
  const { axios, vapi } = load();
  await vapi.createVapiAssistant(NAIL);
  const created = axios.post.mock.calls.find(c => c[0].endsWith('/assistant'))[1];
  expect(created.model.tools).toEqual([{ type: 'endCall' }]);
  expect(created.silenceTimeoutSeconds).toBe(vapi.SILENCE_TIMEOUT_SECONDS);
  await vapi.rebuildAndPatchVapiPrompt(NAIL, []);
  const [, patched] = axios.patch.mock.calls[0];
  expect(patched.model.tools).toEqual([{ type: 'endCall' }]);
  expect(patched.silenceTimeoutSeconds).toBe(vapi.SILENCE_TIMEOUT_SECONDS);
  expect(patched.model.messages.find(m => m.role === 'system').content).toContain('call endCall');
});

test('endCall is added once and other inline tools are kept', async () => {
  const { vapi } = load();
  const other = { type: 'transferCall' };
  const m = await vapi.withCallTools({ toolIds: [], tools: [other, { type: 'endCall' }] });
  expect(m.tools).toEqual([other, { type: 'endCall' }]);
});

test('identifyCaller is attached to preview shops only, and taken off every other assistant', async () => {
  const { vapi } = load();
  const { PREVIEW_EMAILS } = require('../../server/aiPreview');
  const other = await vapi.withCallTools({ toolIds: ['tool_identify', 'tool_other'] }, { email: 'owner@realshop.ca' });
  expect(other.toolIds).not.toContain('tool_identify');
  expect(other.toolIds).toEqual(expect.arrayContaining(['tool_other', 'tool_avail', 'tool_service', 'tool_caller', 'tool_booking']));
  if (PREVIEW_EMAILS.length) {
    const preview = await vapi.withCallTools({ toolIds: ['tool_other'] }, { email: PREVIEW_EMAILS[0] });
    expect(preview.toolIds).toContain('tool_identify');
  }
});
