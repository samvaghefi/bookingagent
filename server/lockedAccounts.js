'use strict';

/**
 * Accounts whose sign-in details can't be changed from the app: no password
 * change, no "forgot password" email, no reset link. Used for the shared demo
 * account, so a prospect can't lock everyone else out. Change its password with
 * scripts/create-demo-account.js --password '<new>'.
 * (Email addresses can't be changed from the app for any account.)
 */
const LOCKED_EMAILS = ['demo@bimblyai.com'];

function isLockedAccount(email) {
  return LOCKED_EMAILS.includes(String(email || '').trim().toLowerCase());
}

const LOCKED_MESSAGE = "This is a demo account, so its sign-in details can't be changed.";

module.exports = { isLockedAccount, LOCKED_MESSAGE, LOCKED_EMAILS };
