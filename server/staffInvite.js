'use strict';
const log = require('./log');

/**
 * Team member invite and password emails (Settings → Team).
 *
 * - Invite: the owner enters only the team member's email; they get a "Set your
 *   password" link (7 days). If the owner already set a password, the email is a
 *   welcome with an optional "set your own password" link; the current password
 *   keeps working until they use it.
 * - Reset: "Forgot your password?" works for team members too (link good 1 hour).
 *
 * Links are signed tokens tied to the sign-in's id, email and password version, so a
 * link stops working once it's used (the password changes), when the owner changes
 * the email, or when the sign-in is removed.
 */

const jwt = require('jsonwebtoken');
const { passwordVersion } = require('./staffAccess');
const { escapeHtml } = require('./security');
const { isLockedAccount } = require('./lockedAccounts');
const { loginUrl, config } = require('./appUrl');

const PURPOSE = 'staff-password';
const INVITE_TTL = '7d';
const RESET_TTL = '1h';
const BIMBLY_EMAIL = 'hello@bimblyai.com';

function staffPasswordToken(staff, kind = 'invite') {
  return jwt.sign(
    { purpose: PURPOSE, kind, staffId: staff.id, email: staff.email, pwv: passwordVersion(staff) },
    process.env.JWT_SECRET,
    { expiresIn: kind === 'reset' ? RESET_TTL : INVITE_TTL }
  );
}

// → { claims } or { error } (decodes only; checkTokenAgainst() compares with the DB row)
function readStaffPasswordToken(token) {
  try {
    const claims = jwt.verify(String(token || ''), process.env.JWT_SECRET);
    if (claims.purpose !== PURPOSE || !claims.staffId) return { error: 'invalid' };
    return { claims };
  } catch (err) {
    return { error: err.name === 'TokenExpiredError' ? 'expired' : 'invalid' };
  }
}

// The link is still good for this sign-in (same email, password not changed since)
function tokenMatches(claims, staff) {
  return !!staff && staff.email === claims.email && passwordVersion(staff) === claims.pwv;
}

function setPasswordLink(staff, kind) {
  return `${config().appUrl}/auth/staff/set-password?token=${staffPasswordToken(staff, kind)}`;
}

const CAN_DO = [
  "See the whole shop's schedule",
  'Add, edit, cancel and reassign bookings',
  'Mark bookings completed or no-show',
  'See walk-ins and mark them served or no-show',
  'Look up clients (view only)',
];

/**
 * The invite email. business: { name, email, team_members }, staff: the staff_accounts row.
 * Pure (no sending) so it can be tested. → { to, from, replyTo, subject, text, html }
 */
function buildInviteEmail(business, staff, link) {
  const shop = business.name || 'your shop';
  const owner = String(business.owner_name || ((business.team_members || business.barbers || [])[0] || {}).name || '').trim();
  const who = owner ? `${owner} at ${shop}` : shop;
  const first = String(staff.member_name || '').trim().split(/\s+/)[0] || 'there';
  const hasPassword = !!staff.password_hash;
  const signIn = loginUrl();
  // The demo shop's mailbox doesn't receive email, so replies go to Bimbly
  const replyTo = business.email && !isLockedAccount(business.email) ? business.email : BIMBLY_EMAIL;

  const subject = hasPassword
    ? `Your sign-in for ${shop} on Bimbly`
    : `${shop} invited you to their Bimbly dashboard`;

  const intro = `${who} has given you access to the shop's Bimbly dashboard, where you can see and manage bookings.`;
  const passwordText = hasPassword
    ? [
        `Sign in at ${signIn}`,
        `Username: ${staff.email}`,
        `Password: the one ${owner || 'the shop owner'} gave you.`,
        '',
        `Want your own password instead? Set one here (link works for 7 days). Your current password keeps working until you do:`,
        link,
      ]
    : [
        'Set your password to get started (link works for 7 days):',
        link,
        '',
        `After that, sign in at ${signIn}`,
        `Username: ${staff.email}`,
      ];

  const text = [
    `Hi ${first},`,
    '',
    intro,
    '',
    ...passwordText,
    '',
    'What you can do:',
    ...CAN_DO.map(c => `- ${c}`),
    '',
    'Forgot your password later? Use "Forgot your password?" on the sign-in page.',
    `Questions? Reply to this email to reach ${owner || shop}.`,
    '',
    '— Bimbly',
  ].join('\n');

  const e = escapeHtml;
  const button = (href, label) =>
    `<p style="margin:20px 0"><a href="${e(href)}" style="background:#2563eb;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">${e(label)}</a></p>`;
  const passwordHtml = hasPassword
    ? `${button(signIn, 'Sign in to the dashboard')}
       <p><strong>Username:</strong> ${e(staff.email)}<br><strong>Password:</strong> the one ${e(owner || 'the shop owner')} gave you.</p>
       <p>Want your own password instead? <a href="${e(link)}">Set your own password</a> (link works for 7 days). Your current password keeps working until you do.</p>`
    : `<p>Set your password to get started:</p>
       ${button(link, 'Set your password')}
       <p style="color:#6b7280;font-size:13px">This link works for 7 days.</p>
       <p>After that, sign in at <a href="${e(signIn)}">${e(signIn.replace(/^https?:\/\//, ''))}</a><br><strong>Username:</strong> ${e(staff.email)}</p>`;

  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:15px;line-height:1.5;color:#111827;max-width:560px">
  <p>Hi ${e(first)},</p>
  <p>${e(intro)}</p>
  ${passwordHtml}
  <p style="margin-bottom:4px"><strong>What you can do:</strong></p>
  <ul style="margin-top:4px">${CAN_DO.map(c => `<li>${e(c)}</li>`).join('')}</ul>
  <p>Forgot your password later? Use “Forgot your password?” on the sign-in page.</p>
  <p>Questions? Reply to this email to reach ${e(owner || shop)}.</p>
  <p>— Bimbly</p>
</div>`;

  return {
    to: staff.email,
    from: { email: BIMBLY_EMAIL, name: `${shop} via Bimbly` },
    replyTo,
    subject,
    text,
    html,
  };
}

function buildResetEmail(staff, link, shopName) {
  const first = String(staff.member_name || '').trim().split(/\s+/)[0] || 'there';
  const shop = shopName ? ` for ${shopName}` : '';
  const e = escapeHtml;
  return {
    to: staff.email,
    from: { email: BIMBLY_EMAIL, name: 'Bimbly' },
    subject: 'Reset your Bimbly password',
    text: `Hi ${first},\n\nClick the link below to set a new password for your Bimbly sign-in${shop}. This link expires in 1 hour.\n\n${link}\n\nIf you didn't ask for this, you can ignore this email. Your password stays the same.\n\n— Bimbly`,
    html: `<p>Hi ${e(first)},</p><p>Click the link below to set a new password for your Bimbly sign-in${e(shop)}. This link expires in 1 hour.</p><p><a href="${e(link)}">Set a new password</a></p><p>If you didn't ask for this, you can ignore this email. Your password stays the same.</p><p>— Bimbly</p>`,
  };
}

// Sending (SendGrid). Throws on failure so the caller can tell the owner.
function mailer() {
  const sgMail = require('@sendgrid/mail');
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
  return sgMail;
}

async function sendInvite(business, staff) {
  const msg = buildInviteEmail(business, staff, setPasswordLink(staff, 'invite'));
  await mailer().send(msg);
  log.info(`📧 Team invite sent to ${staff.member_name} (${business.id || business.name})`);
}

async function sendStaffReset(staff, shopName) {
  await mailer().send(buildResetEmail(staff, setPasswordLink(staff, 'reset'), shopName));
  log.info(`📧 Team password reset email sent (${staff.id})`);
}

module.exports = {
  staffPasswordToken, readStaffPasswordToken, tokenMatches, setPasswordLink,
  buildInviteEmail, buildResetEmail, sendInvite, sendStaffReset, CAN_DO, PURPOSE,
};
