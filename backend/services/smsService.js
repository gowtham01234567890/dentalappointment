let _client = null;
const getClient = () => {
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) {
    throw new Error('Twilio not configured');
  }
  if (!_client) {
    const twilio = require('twilio');
    _client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
  }
  return _client;
};

const sendSmsReminder = async ({ to, patientName, clinicName, dateTime }) => {
  const formatted = new Date(dateTime).toLocaleString('en-IN', {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata'
  });
  await getClient().messages.create({
    body: `Hi ${patientName}, reminder: appointment at ${clinicName} on ${formatted}. Reply STOP to opt out.`,
    from: process.env.TWILIO_PHONE_NUMBER,
    to
  });
};

module.exports = { sendSmsReminder };
