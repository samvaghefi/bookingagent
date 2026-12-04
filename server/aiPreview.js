'use strict';

/**
 * Voice AI preview: shops that try voice-AI changes before every other shop.
 * To start a preview: add the shop's email, edit the preview prompt, gate any new server
 * behaviour on isAiPreview(business), and run evals with --preview. When no preview is
 * running, the list is empty and the preview prompt is a copy of the main prompt.
 *
 * Current preview (2026-12-04, Framar Salon): "same as last time". identifyCaller also gets the
 * caller's last visit (index.js: callerOnFile withLastVisit for preview shops) → offered once
 * after they confirm who they are; service + team member only. Prompt: that one exception.
 *
 * A preview shop's assistant is built from vapi-system-prompt.preview.txt instead of
 * vapi-system-prompt.txt, and the booking webhook applies the preview rules below.
 * Every other shop is unaffected, including when its owner saves settings.
 *
 * To roll a preview out to everyone: copy the preview prompt over vapi-system-prompt.txt,
 * make the rules below apply to every shop, run evals, then scripts/sync-vapi-assistants.js.
 *
 * Past previews: 2026-12-02 on Framar Salon (caller's number from caller ID, prices only
 * when asked, date list in checkAvailability), rolled out to every shop 2026-12-03.
 * 2026-12-03 on Framar Salon (no date before checkAvailability, phone asked once, nameless
 * callers booked as "Phone caller (name not given)", goodbye once), rolled out 2026-12-04.
 * 2026-12-04 on Framar Salon (returning callers: identifyCaller → "Am I speaking with Sarah?",
 * no "first visit?" question, spelled names kept exactly), rolled out 2026-12-04.
 */

const PREVIEW_EMAILS = ['demo@bimblyai.com']; // Framar Salon (demo shop)

function isAiPreview(business) {
  return !!business && PREVIEW_EMAILS.includes(String(business.email || '').trim().toLowerCase());
}

// The prompt has the AI send customerPhone "caller" when the caller says the number they're
// calling from is best (the AI can't see it; on calls it has also sent "same number as calling
// from"). Anything without digits is cleared so fillFromCall() puts in the caller-ID number;
// with no caller ID the AI is asked for the digits. Used for every shop.
function clearCallerPhoneAlias(bookingData) {
  if (bookingData && bookingData.customerPhone && !/\d/.test(String(bookingData.customerPhone))) {
    bookingData.customerPhone = null;
  }
  return bookingData;
}

module.exports = { isAiPreview, clearCallerPhoneAlias, PREVIEW_EMAILS };
