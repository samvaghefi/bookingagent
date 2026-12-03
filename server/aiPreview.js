'use strict';

/**
 * Voice AI preview: shops that try voice-AI changes before every other shop.
 *
 * A preview shop's assistant is built from vapi-system-prompt.preview.txt instead of
 * vapi-system-prompt.txt, and the booking webhook applies the preview rules below.
 * Every other shop is unaffected, including when its owner saves settings.
 *
 * To roll a preview out to everyone: copy the preview prompt over vapi-system-prompt.txt,
 * make the rules below apply to every shop, run evals, then scripts/sync-vapi-assistants.js.
 *
 * Current preview (2026-12-02, found by evals/): the caller's number ("the number I'm
 * calling from" is filled in from caller ID) and prices only when the caller asks.
 */

const PREVIEW_EMAILS = ['demo@bimblyai.com']; // Framar Salon (demo shop)

function isAiPreview(business) {
  return !!business && PREVIEW_EMAILS.includes(String(business.email || '').trim().toLowerCase());
}

// The preview prompt has the AI send customerPhone "caller" when the caller says the number
// they're calling from is best (the AI can't see it). Anything without digits is cleared so
// fillFromCall() puts in the caller-ID number; with no caller ID the AI is asked for digits.
function clearCallerPhoneAlias(bookingData) {
  if (bookingData && bookingData.customerPhone && !/\d/.test(String(bookingData.customerPhone))) {
    bookingData.customerPhone = null;
  }
  return bookingData;
}

module.exports = { isAiPreview, clearCallerPhoneAlias, PREVIEW_EMAILS };
