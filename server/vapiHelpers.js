/**
 * vapiHelpers.js — Pure formatting functions for Vapi system prompt construction.
 * All functions are side-effect free and testable in isolation.
 */
'use strict';

const DAY_ORDER  = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];
const DAY_LABELS = {
  monday: 'Monday', tuesday: 'Tuesday', wednesday: 'Wednesday',
  thursday: 'Thursday', friday: 'Friday', saturday: 'Saturday', sunday: 'Sunday',
};

const TIMEZONE_INFO = {
  'America/Toronto':   { label: 'Eastern Time (ET)',          location: 'Toronto, Canada'    },
  'America/New_York':  { label: 'Eastern Time (ET)',          location: 'New York, USA'       },
  'America/Vancouver': { label: 'Pacific Time (PT)',          location: 'Vancouver, Canada'   },
  'America/Edmonton':  { label: 'Mountain Time (MT)',         location: 'Edmonton, Canada'    },
  'America/Calgary':   { label: 'Mountain Time (MT)',         location: 'Calgary, Canada'     },
  'America/Winnipeg':  { label: 'Central Time (CT)',          location: 'Winnipeg, Canada'    },
  'America/Halifax':   { label: 'Atlantic Time (AT)',         location: 'Halifax, Canada'     },
  'America/St_Johns':  { label: "Newfoundland Time (NT)",     location: "St. John's, Canada"  },
};

// Convert "HH:MM" 24h to "H:MMAM/PM" (e.g. "09:00" → "9AM", "13:30" → "1:30PM")
function format12h(time24) {
  if (!time24) return '';
  const [h, m] = time24.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12  = h % 12 || 12;
  return m === 0 ? `${h12}${ampm}` : `${h12}:${String(m).padStart(2, '0')}${ampm}`;
}

// Format a business_hours object into a human-readable bullet list.
// Only days explicitly present in the object are shown (missing = not configured).
function formatBusinessHours(businessHours) {
  if (!businessHours || typeof businessHours !== 'object') return '(Hours not configured yet)';
  const lines = [];
  for (const day of DAY_ORDER) {
    const cfg = businessHours[day];
    if (!cfg) continue;
    if (cfg.closed) {
      lines.push(`- ${DAY_LABELS[day]}: Closed`);
    } else if (cfg.open && cfg.close) {
      lines.push(`- ${DAY_LABELS[day]}: ${format12h(cfg.open)} – ${format12h(cfg.close)}`);
    }
  }
  return lines.length ? lines.join('\n') : '(Hours not configured yet)';
}

// Convert an integer to spoken English words (supports 0–999).
const _ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
               'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
               'seventeen', 'eighteen', 'nineteen'];
const _TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function numberToWords(n) {
  const num = Math.round(n);
  if (num === 0) return 'zero';
  if (num < 20)  return _ONES[num];
  if (num < 100) {
    const t = Math.floor(num / 10), o = num % 10;
    return o === 0 ? _TENS[t] : `${_TENS[t]}-${_ONES[o]}`;
  }
  if (num < 1000) {
    const h = Math.floor(num / 100), rest = num % 100;
    return rest === 0
      ? `${_ONES[h]} hundred`
      : `${_ONES[h]} hundred ${numberToWords(rest)}`;
  }
  return String(num); // fallback
}

// Spoken length for the voice AI: 30 → "thirty minutes", 60 → "one hour",
// 90 → "one hour and thirty minutes". Never "min"/"mins" (TTS reads those literally).
function spokenDuration(minutes) {
  const total = Math.round(Number(minutes));
  if (!(total > 0)) return '';
  const h = Math.floor(total / 60), m = total % 60;
  const parts = [];
  if (h) parts.push(`${numberToWords(h)} ${h === 1 ? 'hour' : 'hours'}`);
  if (m) parts.push(`${numberToWords(m)} ${m === 1 ? 'minute' : 'minutes'}`);
  return parts.join(' and ');
}

// Spoken price: 68 → "sixty-eight dollars", 12.5 → "twelve dollars and fifty cents", 0 → "free"
function spokenPrice(price) {
  if (price == null || price === '') return '';
  const value = parseFloat(price);
  if (!Number.isFinite(value)) return '';
  if (value === 0) return 'free';
  const dollars = Math.floor(value);
  const cents = Math.round((value - dollars) * 100);
  const d = `${numberToWords(dollars)} ${dollars === 1 ? 'dollar' : 'dollars'}`;
  return cents ? `${d} and ${numberToWords(cents)} cents` : d;
}

// The SERVICES section of the voice prompt: names only. Prices and lengths are
// not in the prompt; the assistant looks them up with the lookupService tool
// when a caller asks about a specific service.
function formatServices(services) {
  if (!Array.isArray(services) || services.length === 0) return '(No services configured yet)';
  const lines = services
    .filter(s => s && s.name && s.is_active !== false)
    .map(s => `- ${s.name}`);
  return lines.length ? lines.join('\n') : '(No services configured yet)';
}

// Return timezone label and location string for a given IANA timezone.
function getTimezoneInfo(timezone) {
  return TIMEZONE_INFO[timezone] || { label: timezone, location: 'Canada' };
}

// Format a team_members array into a human-readable bullet list for the Vapi prompt.
// Supports: legacy string array, object array with {name, role, calendarId}.
function formatTeamMembers(teamMembers) {
  if (!Array.isArray(teamMembers) || teamMembers.length === 0) return '(No team members configured yet)';
  const lines = teamMembers
    .map(m => typeof m === 'string' ? { name: m, role: '' } : m)
    .filter(m => m && m.name)
    .map(m => m.role ? `- ${m.name} (${m.role})` : `- ${m.name}`);
  return lines.length ? lines.join('\n') : '(No team members configured yet)';
}

module.exports = { format12h, formatBusinessHours, formatServices, getTimezoneInfo, formatTeamMembers, numberToWords, spokenDuration, spokenPrice };
