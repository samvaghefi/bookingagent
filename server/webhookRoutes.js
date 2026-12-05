'use strict';

// POST /webhook/booking — everything Vapi sends during and after a call:
// tool calls (checkAvailability, lookupService, saveCallerDetails, identifyCaller,
// bookAppointment) and the end-of-call report. Only Vapi may call it
// (security.vapiWebhookAuth). See CLAUDE.md → Webhook Flow.

const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const { extractFromToolCall, extractBookingInfo, findBusiness, saveBooking } = require('./bookingService');
const { sendCustomerSMS, sendOwnerEmail } = require('./notificationService');
const { maybeScheduleReminder } = require('./reminderService');
const { createCalendarEvent } = require('./calendarService');
const { bookedMessage, handleCheckAvailability, checkBeforeBooking, incompleteBookingMessage, handleLookupService, fillFromCall, identifyCallerReply } = require('./callTools');
const { callerOnFile } = require('./clientService');
const { rememberAvailable, confirmedSlot, rememberCaller, callerDetails, countFailedBooking } = require('./callMemory');
const { clearCallerPhoneAlias } = require('./aiPreview');
const payments = require('./paymentsService');
const { recordCall } = require('./callLog');
const security = require('./security');

const router = express.Router();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

// Webhook endpoint for Vapi calls
router.post('/webhook/booking', security.vapiWebhookAuth(), async (req, res) => {
  try {
    console.log('📞 Received booking webhook');
    console.log('Message type:', req.body?.message?.type);

    const message = req.body.message || req.body;
    const messageType = message.type;

    // ── Type A: Custom Tool Call ──────────────────────────────────────────────
    if (messageType === 'tool-calls') {
      const toolCalls = message.toolCallList || message.toolCalls || [];
      console.log('Tool calls received:', toolCalls.map(tc => tc.function?.name).join(', '));

      const phoneNumber = message.call?.customer?.number;
      const assistantId = message.call?.assistantId;
      const callId = message.call?.id;
      const parseArgs = tc => {
        const a = tc.function?.arguments;
        if (typeof a !== 'string') return a || {};
        try { return JSON.parse(a); } catch { return {}; }
      };

      const business = toolCalls.length ? await findBusiness(phoneNumber, assistantId) : null;
      if (!business) {
        console.log('⚠️  Business not found for phone:', phoneNumber);
        return res.status(200).json({
          results: toolCalls.map(tc => ({ toolCallId: tc.id, result: 'Error: business not found' }))
        });
      }
      console.log(`✅ Found business: ${business.name}`);

      // checkAvailability: answer every availability question from the live calendar
      const results = [];
      for (const tc of toolCalls.filter(t => t.function?.name === 'checkAvailability')) {
        const args = parseArgs(tc);
        let result;
        try {
          result = await handleCheckAvailability(business, args, { onAvailable: slot => rememberAvailable(callId, slot) });
        } catch (err) {
          console.error('❌ checkAvailability failed:', err.message);
          result = "I couldn't check the schedule just now. Tell the caller you'll book their preferred time and the shop will text to confirm, then call bookAppointment.";
        }
        console.log('📅 checkAvailability', JSON.stringify(args), '→', result);
        results.push({ toolCallId: tc.id, result });
      }

      // identifyCaller: returning client? From caller ID only, never a spoken number.
      // With their last visit, for "same as last time?" (every shop since 2026-12-04).
      for (const tc of toolCalls.filter(t => t.function?.name === 'identifyCaller')) {
        const onFile = await callerOnFile(business, phoneNumber, { withLastVisit: true });
        const result = identifyCallerReply(onFile, business.timezone || undefined);
        console.log('🪪 identifyCaller →', onFile.kind);
        results.push({ toolCallId: tc.id, result });
      }

      // saveCallerDetails: remember the caller's name (and phone / note) for this call
      for (const tc of toolCalls.filter(t => t.function?.name === 'saveCallerDetails')) {
        const args = parseArgs(tc);
        await rememberCaller(callId, args);
        console.log('👤 saveCallerDetails', JSON.stringify(args));
        results.push({ toolCallId: tc.id, result: args.customerName ? `Saved: ${args.customerName}. Carry on with the booking.` : 'No name was given. Ask the caller for their name, then call saveCallerDetails again.' });
      }

      // lookupService: is a service offered, and its price and length (in words)
      for (const tc of toolCalls.filter(t => t.function?.name === 'lookupService')) {
        const args = parseArgs(tc);
        let result;
        try {
          result = await handleLookupService(business, args);
        } catch (err) {
          console.error('❌ lookupService failed:', err.message);
          result = "I couldn't look up the service menu just now. Tell the caller the shop will confirm the price and time by text, and carry on with the booking.";
        }
        console.log('💇 lookupService', JSON.stringify(args), '→', result);
        results.push({ toolCallId: tc.id, result });
      }

      const toolCall = toolCalls.find(tc => tc.function?.name === 'bookAppointment');
      if (!toolCall) {
        return res.status(200).json({ results });
      }

      const toolCallArgs = parseArgs(toolCall);
      const bookingData = extractFromToolCall(toolCallArgs);
      console.log('Extracted booking data:', bookingData);

      // The model sometimes calls bookAppointment with no (or some) arguments and then
      // repeats the empty call. Fill gaps from what this call already confirmed.
      // customerPhone "caller" (no digits) = the number they're calling from (aiPreview.js)
      clearCallerPhoneAlias(bookingData);
      const known = fillFromCall(bookingData, await confirmedSlot(callId), phoneNumber, await callerDetails(callId));
      clearCallerPhoneAlias(bookingData);

      // Never save an incomplete booking
      let incomplete = incompleteBookingMessage(bookingData, known);
      if (incomplete) {
        const attempts = await countFailedBooking(callId);
        const onlyNameMissing = !bookingData.name && !incompleteBookingMessage({ ...bookingData, name: 'x' });
        if (onlyNameMissing && attempts >= 3) {
          // Last resort: everything but the name is known and the model is stuck. Book it
          // so the caller isn't lost; the shop has their number.
          bookingData.name = 'Phone caller (name not given)';
          bookingData.specialRequests = [bookingData.specialRequests !== 'none' && bookingData.specialRequests, 'Name not captured on the call'].filter(Boolean).join(' · ');
          console.log('⚠️  bookAppointment kept arriving without a name; booking with a placeholder name');
          incomplete = null;
        } else {
          console.log(`🚫 bookAppointment called with missing fields (attempt ${attempts}), not saved:`, JSON.stringify(toolCallArgs));
          let reply = incomplete;
          if (attempts >= 5) {
            // Stuck: stop the loop so the call doesn't end in silence. The shop has the caller's number.
            reply = 'NOT BOOKED, and do NOT call bookAppointment again on this call. Tell the caller you have their details and the shop will call or text them shortly to confirm the appointment. Then ask if there is anything else; if not, say goodbye and call endCall.';
            if (attempts === 5) {
              sendOwnerEmail(business, `Call needs a follow-up: ${business.name}`,
                `The AI receptionist could not complete a booking on a call.\n\nCaller: ${bookingData.name || 'unknown'}\nPhone: ${bookingData.customerPhone || phoneNumber || 'unknown'}\nService: ${bookingData.service || 'unknown'}\nDate: ${bookingData.date || 'unknown'}  Time: ${bookingData.time || 'unknown'}\nTeam member: ${bookingData.preferredBarber || 'any'}\nVapi call: ${callId || 'n/a'}\n\nPlease contact them to confirm.`, { toShop: true }).catch(() => {});
            }
          } else if (!bookingData.date || !bookingData.time || !bookingData.service) {
            // checkAvailability's arguments arrive reliably; a specific-time check is remembered for this call
            reply += ' If you cannot fill in the arguments, first call checkAvailability with the exact date, time (HH:MM), service and team member the caller chose, then call bookAppointment again.';
          }
          results.push({ toolCallId: toolCall.id, result: reply });
          return res.status(200).json({ results });
        }
      }

      // Same booking already saved on this call (the model repeated the tool call)
      if (callId) {
        const { data: dupes } = await supabase.from('bookings').select('id')
          .eq('vapi_call_id', callId)
          .eq('appointment_date', bookingData.date)
          .eq('appointment_time', `${String(bookingData.time).slice(0, 5)}:00`)
          .limit(1);
        if (dupes && dupes.length) {
          console.log('ℹ️  Duplicate bookAppointment on the same call, not saved again');
          results.push({ toolCallId: toolCall.id, result: bookedMessage(bookingData, business.timezone, { repeat: true }) });
          return res.status(200).json({ results });
        }
      }

      // Re-check right before saving so two callers can't take the same time
      const slot = await checkBeforeBooking(business, {
        date: bookingData.date, time: bookingData.time, service: bookingData.service, preferredBarber: bookingData.preferredBarber,
      });
      if (!slot.ok) {
        console.log('🚫 Booking refused, time not available:', bookingData.date, bookingData.time);
        results.push({ toolCallId: toolCall.id, result: slot.message });
        return res.status(200).json({ results });
      }
      if (slot.durationMinutes) bookingData.durationMinutes = slot.durationMinutes;
      if (slot.teamMember) bookingData.preferredBarber = slot.teamMember;

      const depositStatus = payments.depositsActive(business) ? 'pending' : 'none';
      const savedBooking = await saveBooking(business, bookingData, callId, depositStatus);

      // Send notifications (non-blocking)
      let smsSent = false;
      try {
        smsSent = (await sendCustomerSMS(business, savedBooking)) !== false;
        await sendOwnerEmail(business, savedBooking);
        await createCalendarEvent(business, savedBooking);
        await maybeScheduleReminder(business, savedBooking);
        await supabase
          .from('bookings')
          .update({ sms_sent: true, email_sent: true })
          .eq('id', savedBooking.id);
      } catch (notificationError) {
        console.error('⚠️  Notification error:', notificationError);
      }

      // Respond to Vapi with what was booked, so the AI confirms and wraps up instead of retrying
      results.push({ toolCallId: toolCall.id, result: bookedMessage(bookingData, business.timezone, { smsSent }) });
      return res.status(200).json({ results });
    }

    // ── Type B: End-of-Call Report (regex fallback) ───────────────────────────
    if (messageType === 'end-of-call-report') {
      const phoneNumber = message.phoneNumber?.number;
      const assistantId = message.assistant?.id;
      const callId = message.call?.id;

      const business = await findBusiness(phoneNumber, assistantId);
      // Every call goes into call_log with its Vapi cost (admin console). Never throws.
      await recordCall(message, business && business.id);
      if (!business) {
        console.log('⚠️  Business not found for phone:', phoneNumber);
        return res.status(200).json({ success: false, message: 'Business not found' });
      }

      console.log(`✅ Found business: ${business.name}`);

      // The bookAppointment tool is the source of truth. If it was used on this
      // call (booked, or refused because the time was taken), don't re-create a
      // booking from the transcript.
      if (JSON.stringify(message).includes('bookAppointment')) {
        console.log('ℹ️  End-of-call report: booking handled by the bookAppointment tool, skipping fallback');
        return res.status(200).json({ success: true, skipped: 'handled_by_tool' });
      }
      if (callId) {
        const { data: existing } = await supabase.from('bookings').select('id').eq('vapi_call_id', callId).limit(1);
        if (existing && existing.length) {
          return res.status(200).json({ success: true, skipped: 'already_saved' });
        }
      }

      const bookingData = extractBookingInfo(req.body);
      console.log('Extracted booking data:', bookingData);

      if (!bookingData.customerPhone || !bookingData.name || !bookingData.date || !bookingData.time) {
        console.log('⚠️  Incomplete booking data:', bookingData);
        return res.status(200).json({ success: false, message: 'Incomplete booking data' });
      }

      const depositStatus = payments.depositsActive(business) ? 'pending' : 'none';
      const savedBooking = await saveBooking(business, bookingData, callId, depositStatus);

      try {
        await sendCustomerSMS(business, savedBooking);
        await sendOwnerEmail(business, savedBooking);
        await createCalendarEvent(business, savedBooking);
        await maybeScheduleReminder(business, savedBooking);
        await supabase
          .from('bookings')
          .update({ sms_sent: true, email_sent: true })
          .eq('id', savedBooking.id);
      } catch (notificationError) {
        console.error('⚠️  Notification error:', notificationError);
      }

      return res.status(200).json({ success: true, bookingId: savedBooking.id });
    }

    // Unknown message type — acknowledge without processing
    return res.status(200).json({ received: true });

  } catch (error) {
    console.error('❌ Webhook error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
