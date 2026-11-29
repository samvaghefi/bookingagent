'use strict';

/**
 * Accounts whose sign-in details can't be changed from the app: no password
 * change, no "forgot password" email, no reset link. Used for the shared demo
 * accounts (Framar Salon, Fade Room, Minh Nail Bar), so a prospect can't lock
 * everyone else out. Change a password with
 * scripts/create-demo-account.js [--shop fade-room|minh-nail-bar] --password '<new>'.
 * (Email addresses can't be changed from the app for any account.)
 */
const LOCKED_EMAILS = ['demo@bimblyai.com', 'faderoom@bimblyai.com', 'naildemo@bimblyai.com'];

function isLockedAccount(email) {
  return LOCKED_EMAILS.includes(String(email || '').trim().toLowerCase());
}

const LOCKED_MESSAGE = "This is a demo account, so its sign-in details can't be changed.";

module.exports = { isLockedAccount, LOCKED_MESSAGE, LOCKED_EMAILS };
