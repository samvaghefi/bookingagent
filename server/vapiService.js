/**
 * Vapi AI Assistant Service
 * Handles creating, updating, and deleting Vapi voice assistants per business.
 *
 * Required env vars:
 *   VAPI_API_KEY — Vapi API key (Bearer token)
 *
 * System prompt source of truth: vapi-system-prompt.txt (version-controlled).
 * The template assistant on Vapi is cloned for its non-prompt config only.
 */

const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { formatBusinessHours, formatServices, getTimezoneInfo, formatTeamMembers } = require('./vapiHelpers');

// Load the canonical system prompt template from disk (version-controlled source of truth)
const PROMPT_TEMPLATE_PATH = path.join(__dirname, '..', 'vapi-system-prompt.txt');
// Voice AI preview shops (server/aiPreview.js) get the preview prompt instead
const PREVIEW_PROMPT_TEMPLATE_PATH = path.join(__dirname, '..', 'vapi-system-prompt.preview.txt');
function loadSystemPromptTemplate(preview = false) {
  return fs.readFileSync(preview ? PREVIEW_PROMPT_TEMPLATE_PATH : PROMPT_TEMPLATE_PATH, 'utf8');
}

const VAPI_BASE = 'https://api.vapi.ai';
// Vapi assistant "Bimbly template - do not delete": every new shop's assistant is cloned from it.
// It was Sams Barbershop's (shop deleted 2026-11-29); it has no phone number and no shop. Never delete it.
const TEMPLATE_ASSISTANT_ID = 'f7e41498-1d7b-4297-866f-c070c0bdd92e';

// Fields returned by GET /assistant that are NOT accepted by POST /assistant.
// Sending these back causes a 400.
const SERVER_ASSIGNED_FIELDS = [
  'id', 'createdAt', 'updatedAt', 'orgId',
  'phoneNumbers', 'phoneNumberId', 'squadId',
  'isPublished', 'publishedAt', 'subscribedPlan',
  'isServerUrlSecretSet',
];

// ── checkAvailability tool ────────────────────────────────────────────────────
// Lets the assistant ask the server which times are open before offering any.
// Created once in Vapi (or found by name) and attached to every assistant.
const AVAILABILITY_TOOL_NAME = 'checkAvailability';
const WEBHOOK_URL = `${process.env.RENDER_EXTERNAL_URL || process.env.BASE_URL || 'https://bookingagent-gmo2.onrender.com'}/webhook/booking`;

// Where Vapi sends tool calls and call reports. With VAPI_WEBHOOK_SECRET set, Vapi also sends
// it in a header, and the server can refuse anything else (security.vapiWebhookAuth).
function webhookServer() {
  const secret = String(process.env.VAPI_WEBHOOK_SECRET || '').trim();
  return secret
    ? { url: WEBHOOK_URL, headers: { [require('./security').VAPI_SECRET_HEADER]: secret } }
    : { url: WEBHOOK_URL };
}
const AVAILABILITY_TOOL = {
  type: 'function',
  function: {
    name: AVAILABILITY_TOOL_NAME,
    description: 'Check which appointment times are open. Call this BEFORE suggesting, offering or confirming any day or time. The reply lists the only times you may offer.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'The day the caller wants, as YYYY-MM-DD in the shop time zone. "today" and "tomorrow" also work.' },
        time: { type: 'string', description: 'Optional. The start time the caller asked for, as HH:MM 24-hour (e.g. 14:30). Leave out to get all open times that day.' },
        service: { type: 'string', description: 'Optional. The exact service name from the SERVICES list (as lookupService gave it), so the right appointment length is checked. Several services in one visit: join the names with " + ".' },
        preferredBarber: { type: 'string', description: 'Optional. The team member the caller asked for. Leave out if no preference.' },
      },
      required: ['date'],
    },
  },
  get server() { return webhookServer(); },
  messages: [{ type: 'request-start', content: 'One moment while I check the schedule.' }],
};

// ── lookupService tool ────────────────────────────────────────────────────────
// The prompt lists service names only. When a caller asks about a service, the
// assistant calls this to learn whether it exists and its price and length.
const SERVICE_TOOL_NAME = 'lookupService';
const SERVICE_TOOL = {
  type: 'function',
  function: {
    name: SERVICE_TOOL_NAME,
    description: 'Look up one service the caller asked about. Returns whether the shop offers it and its price and how long it takes. Call this whenever a caller asks about a service, its price or how long it takes, before you answer.',
    parameters: {
      type: 'object',
      properties: {
        service: { type: 'string', description: "The service in the caller's words, e.g. \"women's haircut\", \"balayage\", \"colour\"." },
      },
      required: ['service'],
    },
  },
  get server() { return webhookServer(); },
};

// ── saveCallerDetails tool ────────────────────────────────────────────────────
// The model often calls bookAppointment with no arguments. One-field tool calls
// arrive fine, so the assistant saves the caller's name the moment it hears it;
// the server (callMemory) fills it into the booking if the booking call is empty.
const CALLER_TOOL = {
  type: 'function',
  function: {
    name: 'saveCallerDetails',
    description: "Save the caller's name as soon as they tell you it (before anything else). Call it again if you learn their phone number or a note for the appointment.",
    parameters: {
      type: 'object',
      properties: {
        customerName: { type: 'string', description: "The caller's name as they said it: first and last name. If you only have a first name so far, send that now and call again once you have the last name." },
        customerPhone: { type: 'string', description: 'Optional. Their phone number, if they gave one.' },
        specialRequests: { type: 'string', description: 'Optional. A note for the appointment, e.g. "low fade".' },
      },
      required: ['customerName'],
    },
  },
  get server() { return webhookServer(); },
};

// ── identifyCaller tool (voice AI preview only, server/aiPreview.js) ──────────
// The server looks up the caller-ID number (never a number the caller says) and replies
// whether a returning client has it and how to greet them. Attached to preview shops only.
const IDENTIFY_TOOL = {
  type: 'function',
  function: {
    name: 'identifyCaller',
    description: "Find out if the caller is a returning client, from their caller ID. Call it once, right after the caller's first words, before you reply. The reply says how to greet them.",
    parameters: { type: 'object', properties: {} },
  },
  get server() { return webhookServer(); },
};

// ── bookAppointment tool (made by code) ───────────────────────────────────────
// Replaces the tool first made by hand in the Vapi dashboard (LEGACY_BOOKING_TOOL_ID),
// which arrived empty on most calls. Same name, so the webhook doesn't change.
const LEGACY_BOOKING_TOOL_ID = '97f86d72-3fc7-44bd-82f1-9b76b270023e';
const BOOKING_TOOL = {
  type: 'function',
  function: {
    name: 'bookAppointment',
    description: 'Book the appointment. Only after checkAvailability said the time is open and you have the caller\'s name and phone number. Fill in every field you know.',
    parameters: {
      type: 'object',
      properties: {
        customerName: { type: 'string', description: "The caller's full name." },
        customerPhone: { type: 'string', description: "The caller's phone number." },
        service: { type: 'string', description: 'The exact service name from lookupService. Several services in one visit: join the names with " + ".' },
        appointmentDate: { type: 'string', description: 'Date as YYYY-MM-DD.' },
        appointmentTime: { type: 'string', description: 'Start time as HH:MM, 24-hour.' },
        preferredBarber: { type: 'string', description: 'The team member the caller chose; empty for no preference.' },
        specialRequests: { type: 'string', description: 'Notes for the appointment, or "none".' },
        callbackNumber: { type: 'string', description: 'Best number to reach them, if different from customerPhone.' },
        // Text, not boolean/number: with these two typed fields the model's arguments kept arriving empty
        isNewCustomer: { type: 'string', description: '"yes" if this is their first visit, otherwise "no".' },
        serviceCount: { type: 'string', description: 'How many services in this visit, e.g. "1".' },
      },
      required: ['customerName', 'customerPhone', 'service', 'appointmentDate', 'appointmentTime'],
    },
  },
  get server() { return webhookServer(); },
};

// Tool ids by name, found once (or created) in Vapi
const toolIds = {
  [AVAILABILITY_TOOL_NAME]: process.env.VAPI_AVAILABILITY_TOOL_ID || null,
  [SERVICE_TOOL_NAME]: process.env.VAPI_SERVICE_TOOL_ID || null,
  saveCallerDetails: process.env.VAPI_CALLER_TOOL_ID || null,
  bookAppointment: process.env.VAPI_BOOKING_TOOL_ID || null,
  identifyCaller: process.env.VAPI_IDENTIFY_TOOL_ID || null,
};

async function ensureTool(def) {
  const name = def.function.name;
  if (toolIds[name]) return toolIds[name];
  try {
    const list = await axios.get(`${VAPI_BASE}/tool?limit=100`, { headers: vapiHeaders(), timeout: 15000 });
    // (never pick up the old hand-made bookAppointment tool)
    const existing = (list.data || []).find(t => t.function && t.function.name === name && t.id !== LEGACY_BOOKING_TOOL_ID);
    if (existing) {
      toolIds[name] = existing.id;
      return existing.id;
    }
    const created = await axios.post(`${VAPI_BASE}/tool`, def, { headers: vapiHeaders(), timeout: 15000 });
    toolIds[name] = created.data.id;
    console.log(`Vapi ${name} tool created: ${created.data.id}`);
    return created.data.id;
  } catch (err) {
    throw new Error(vapiError(err));
  }
}

const ensureAvailabilityTool = () => ensureTool(AVAILABILITY_TOOL);
const ensureServiceTool = () => ensureTool(SERVICE_TOOL);
const ensureCallerTool = () => ensureTool(CALLER_TOOL);
const ensureBookingTool = () => ensureTool(BOOKING_TOOL);
const ensureIdentifyTool = () => ensureTool(IDENTIFY_TOOL);

// Tool definitions a shop's assistant gets (the eval runner uses this too)
function callToolDefs(business) {
  const defs = [AVAILABILITY_TOOL, SERVICE_TOOL, CALLER_TOOL, BOOKING_TOOL];
  if (require('./aiPreview').isAiPreview(business)) defs.unshift(IDENTIFY_TOOL);
  return defs;
}

// Model config with the call tools attached: checkAvailability, lookupService,
// saveCallerDetails and the code-made bookAppointment (replacing the old one).
// Keeps any other tools the assistant has.
// Output token cap for the voice model. Vapi's default (250) is too small: a short spoken
// line plus a filled-in bookAppointment is ~260 tokens, so the tool call was cut off and
// Vapi sent it as {} (75 of 80 bookAppointment calls, 2026-11-27). A cap, not a target:
// spoken replies stay as short as the prompt asks.
const MODEL_MAX_TOKENS = 1000;

// Vapi's built-in endCall tool: the AI hangs up after it says goodbye (the prompt says when).
// Without it a call only ended when the caller hung up, so idle minutes were billed.
const END_CALL_TOOL = { type: 'endCall' };

// Backup for when nobody speaks (caller walked away, line left open): hang up after this
// many seconds of silence. Vapi's default is 30.
const SILENCE_TIMEOUT_SECONDS = 20;

// business decides the preview-only tools: identifyCaller is added for preview shops and
// taken off every other assistant.
async function withCallTools(model, business = null) {
  const wanted = [];
  for (const def of callToolDefs(business)) wanted.push(await ensureTool(def));
  const identifyId = await ensureIdentifyTool();
  const current = (Array.isArray(model && model.toolIds) ? model.toolIds : []).filter(id => id !== LEGACY_BOOKING_TOOL_ID && id !== identifyId);
  const inline = Array.isArray(model && model.tools) ? model.tools : [];
  return {
    ...(model || {}),
    maxTokens: Math.max(Number(model && model.maxTokens) || 0, MODEL_MAX_TOKENS),
    toolIds: [...current, ...wanted.filter(id => !current.includes(id))],
    tools: [...inline.filter(t => t && t.type !== 'endCall'), END_CALL_TOOL],
  };
}

// Vapi fills this in on every call with the current date/time in the shop's time zone
function currentDateTimeTemplate(tz) {
  return `{{"now" | date: "%A, %B %-d, %Y, %-I:%M %p", "${tz}"}}`;
}

// The first thing callers hear. Built from the shop's current name so it never
// keeps the template assistant's greeting (it used to say "Sams Barbershop" for every shop).
function greetingFor(business) {
  return `Hello! Thank you for calling ${business.name}. How can I help you today?`;
}

function assistantNameFor(business) {
  return `${business.name} Receptionist`.substring(0, 40); // Vapi limit: 40 characters
}

function vapiHeaders() {
  return {
    Authorization: `Bearer ${process.env.VAPI_API_KEY}`,
    'Content-Type': 'application/json',
  };
}

// Extract a human-readable error message from an Axios error
function vapiError(err) {
  if (err.response) {
    const body = JSON.stringify(err.response.data);
    return `Vapi ${err.response.status}: ${body}`;
  }
  return err.message;
}

// ── buildSystemPrompt ────────────────────────────────────────────────────────
// Loads vapi-system-prompt.txt from disk and substitutes all business-specific
// placeholders. Returns the fully substituted string ready to send to Vapi.
function buildSystemPrompt(business, { services = [], businessHours = null } = {}) {
  const tz    = business.timezone || 'America/Toronto';
  const langs = Array.isArray(business.supported_languages) ? business.supported_languages : ['en'];
  const tzInfo = getTimezoneInfo(tz);

  // Build deposit policy text (replaces {{depositPolicy}} placeholder)
  let depositPolicyText = '';
  if (require('./paymentsService').depositsActive(business)) {
    const amountDollars = business.deposit_amount != null
      ? (business.deposit_amount / 100).toFixed(0)
      : '25';
    depositPolicyText = `DEPOSIT POLICY:\nThis business holds appointments with a CA$${amountDollars} no-show fee. After the booking, the customer gets a text with a secure link to add a card. Nothing is charged now: the card is only charged CA$${amountDollars} if they miss the appointment. They still pay for the service at the shop.`;
  }

  let prompt = loadSystemPromptTemplate(require('./aiPreview').isAiPreview(business));
  prompt = prompt
    .replace(/\{\{businessName\}\}/g,     business.name)
    .replace(/\{\{businessLocation\}\}/g, business.address || tzInfo.location)
    .replace(/\{\{timezoneLabel\}\}/g,    tzInfo.label)
    .replace(/\{\{openingHours\}\}/g,     formatBusinessHours(businessHours || business.business_hours || null))
    .replace(/\{\{services\}\}/g,         formatServices(services))
    .replace(/\{\{teamMembers\}\}/g,      formatTeamMembers(business.team_members || business.barbers || []))
    .replace(/\{\{depositPolicy\}\}/g,    depositPolicyText)
    .replace(/\{\{currentDateTime\}\}/g,  currentDateTimeTemplate(tz));

  if (!langs.includes('ko')) {
    prompt = prompt
      .replace(/\{\{supportedLanguages\}\}/g, 'en')
      .replace(/en, ko/g, 'en')
      .replace(/English or Korean/g, 'English')
      .replace(/English and Korean/g, 'English')
      .replace(/speak in English or Korean/g, 'speak in English')
      .replace(/- Example for en\+ko:.*\n/g, '')
      .replace(/- If the business supports multiple languages.*\n/g, '');
  } else {
    prompt = prompt.replace(/\{\{supportedLanguages\}\}/g, 'en, ko');
  }
  return prompt;
}

// ── createVapiAssistant ───────────────────────────────────────────────────────
// Clones the template assistant and customises it for the given business.
async function createVapiAssistant(business, { services = [], businessHours = null } = {}) {
  // 1. Fetch template config
  let template;
  try {
    const res = await axios.get(
      `${VAPI_BASE}/assistant/${TEMPLATE_ASSISTANT_ID}`,
      { headers: vapiHeaders(), timeout: 15000 }
    );
    template = res.data;
  } catch (err) {
    throw new Error(vapiError(err));
  }

  // 2-3. Build system prompt from template file with all placeholders substituted
  const messages = (template.model && template.model.messages) || [];
  const sysMsgIndex = messages.findIndex(m => m.role === 'system');
  const systemPrompt = buildSystemPrompt(business, { services, businessHours });

  // 4. Build the new assistant config — strip all server-assigned / read-only fields
  const newConfig = { ...template };
  for (const field of SERVER_ASSIGNED_FIELDS) {
    delete newConfig[field];
  }

  newConfig.server = webhookServer();
  newConfig.name = assistantNameFor(business);
  newConfig.firstMessage = greetingFor(business);
  newConfig.silenceTimeoutSeconds = SILENCE_TIMEOUT_SECONDS;

  if (newConfig.model) {
    const updatedMessages = [...messages];
    if (sysMsgIndex >= 0) {
      updatedMessages[sysMsgIndex] = { ...messages[sysMsgIndex], content: systemPrompt };
    }
    newConfig.model = await withCallTools({ ...newConfig.model, messages: updatedMessages }, business);
  }

  // 5. Create the assistant
  let created;
  try {
    const res = await axios.post(
      `${VAPI_BASE}/assistant`,
      newConfig,
      { headers: vapiHeaders(), timeout: 15000 }
    );
    created = res.data;
  } catch (err) {
    throw new Error(vapiError(err));
  }

  console.log(`Vapi assistant created for ${business.name}: ${created.id}`);
  return created.id;
}

// ── attachPhoneNumber ─────────────────────────────────────────────────────────
// Registers a Twilio number in Vapi and links it to the assistant, so calls to
// the number are answered. Vapi points the Twilio number at its inbound handler.
// Safe to re-run: an already-registered number is just re-linked.
async function attachPhoneNumber(phoneNumber, assistantId, name) {
  if (!phoneNumber || !assistantId) throw new Error('attachPhoneNumber needs a number and an assistant');
  let existing;
  try {
    const res = await axios.get(`${VAPI_BASE}/phone-number?limit=1000`, { headers: vapiHeaders(), timeout: 15000 });
    existing = (res.data || []).find(n => n.number === phoneNumber);
  } catch (err) {
    throw new Error(vapiError(err));
  }

  try {
    if (existing) {
      if (existing.assistantId !== assistantId) {
        await axios.patch(`${VAPI_BASE}/phone-number/${existing.id}`, { assistantId }, { headers: vapiHeaders(), timeout: 15000 });
      }
      console.log(`Vapi number ${phoneNumber} linked to assistant ${assistantId}`);
      return existing.id;
    }
    const res = await axios.post(`${VAPI_BASE}/phone-number`, {
      provider: 'twilio',
      number: phoneNumber,
      twilioAccountSid: process.env.TWILIO_ACCOUNT_SID,
      twilioAuthToken: process.env.TWILIO_AUTH_TOKEN,
      assistantId,
      name: String(name || 'Bimbly').substring(0, 40),
    }, { headers: vapiHeaders(), timeout: 20000 });
    console.log(`Vapi number registered: ${phoneNumber} → assistant ${assistantId}`);
    return res.data.id;
  } catch (err) {
    throw new Error(vapiError(err));
  }
}

// ── deleteVapiAssistant ───────────────────────────────────────────────────────
// Deletes a Vapi assistant — used for cleanup if provisioning fails.
async function deleteVapiAssistant(assistantId) {
  try {
    await axios.delete(
      `${VAPI_BASE}/assistant/${assistantId}`,
      { headers: vapiHeaders(), timeout: 15000 }
    );
  } catch (err) {
    throw new Error(vapiError(err));
  }
  console.log(`Vapi assistant deleted: ${assistantId}`);
}

// ── rebuildAndPatchVapiPrompt ─────────────────────────────────────────────────
// Full prompt rebuild from vapi-system-prompt.txt + current business data.
// Fetches the live assistant, replaces the system message, and PATCHes Vapi.
// Returns silently if no vapi_assistant_id — safe to call unconditionally.
async function rebuildAndPatchVapiPrompt(business, services) {
  const assistantId = business.vapi_assistant_id;
  if (!assistantId || !process.env.VAPI_API_KEY) return;

  const systemPrompt = buildSystemPrompt(business, {
    services: services || [],
    businessHours: business.business_hours || null,
  });

  let current;
  try {
    const res = await axios.get(
      `${VAPI_BASE}/assistant/${assistantId}`,
      { headers: vapiHeaders(), timeout: 15000 }
    );
    current = res.data;
  } catch (err) {
    throw new Error(vapiError(err));
  }

  const messages = (current.model && current.model.messages) || [];
  const sysMsgIndex = messages.findIndex(m => m.role === 'system');
  const updatedMessages = [...messages];
  if (sysMsgIndex >= 0) {
    updatedMessages[sysMsgIndex] = { ...messages[sysMsgIndex], content: systemPrompt };
  } else {
    updatedMessages.push({ role: 'system', content: systemPrompt });
  }

  const model = await withCallTools({ ...current.model, messages: updatedMessages }, business);
  try {
    await axios.patch(
      `${VAPI_BASE}/assistant/${assistantId}`,
      { model, firstMessage: greetingFor(business), name: assistantNameFor(business), server: webhookServer(), silenceTimeoutSeconds: SILENCE_TIMEOUT_SECONDS },
      { headers: vapiHeaders(), timeout: 15000 }
    );
  } catch (err) {
    throw new Error(vapiError(err));
  }

  console.log(`Vapi prompt rebuilt for ${business.name} (${assistantId})`);
}

// ── Keep tool definitions current ─────────────────────────────────────────────
// ensureTool() only creates missing tools. This also updates existing ones, so
// description changes in code reach Vapi.
async function syncToolDefinitions() {
  for (const def of [AVAILABILITY_TOOL, SERVICE_TOOL, CALLER_TOOL, BOOKING_TOOL, IDENTIFY_TOOL]) {
    const id = await ensureTool(def);
    await axios.patch(`${VAPI_BASE}/tool/${id}`, { function: def.function, server: def.server, ...(def.messages ? { messages: def.messages } : {}) },
      { headers: vapiHeaders(), timeout: 15000 }).catch(err => { throw new Error(vapiError(err)); });
  }
  console.log('Vapi tool definitions updated');
}

module.exports = { IDENTIFY_TOOL, callToolDefs, MODEL_MAX_TOKENS, SILENCE_TIMEOUT_SECONDS, withCallTools, webhookServer, createVapiAssistant, deleteVapiAssistant, buildSystemPrompt, rebuildAndPatchVapiPrompt, ensureAvailabilityTool, ensureServiceTool, syncToolDefinitions, attachPhoneNumber, greetingFor, AVAILABILITY_TOOL, SERVICE_TOOL, CALLER_TOOL, BOOKING_TOOL, LEGACY_BOOKING_TOOL_ID };
