const jwt = require('jsonwebtoken');

// Deposit links sent by text: /deposit/<token> (24h). The card is saved and charged
// on the shop's own Stripe account; see paymentsService.js.
function createDepositToken(booking) {
  return jwt.sign({ bookingId: booking.id }, process.env.JWT_SECRET, { expiresIn: '24h' });
}

module.exports = { createDepositToken };
