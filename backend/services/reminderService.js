const cron = require('node-cron');
const Appointment = require('../models/Appointment');
const Center = require('../models/Center');
const { sendReminder } = require('./emailService');
const { sendSmsReminder } = require('./smsService');

const runReminderJob = () => {
  // Runs every hour at :00
  cron.schedule('0 * * * *', async () => {
    try {
      const now = new Date();
      const in23h = new Date(now.getTime() + 23 * 60 * 60 * 1000);
      const in25h = new Date(now.getTime() + 25 * 60 * 60 * 1000);

      const upcoming = await Appointment.find({
        dateTime: { $gte: in23h, $lte: in25h },
        status: 'CONFIRMED',
        reminderSent: false
      });

      for (const appt of upcoming) {
        const center = await Center.findById(appt.center);
        if (!center) continue;
        try {
          await sendReminder({
            to: appt.patientEmail,
            patientName: appt.patientName,
            clinicName: center.name,
            dateTime: appt.dateTime
          });
          await Appointment.findByIdAndUpdate(appt._id, { reminderSent: true });
        } catch (emailErr) {
          console.error(`Email reminder failed for appointment ${appt._id}:`, emailErr.message);
        }

        // SMS reminder — only if Twilio is configured and patient has a phone
        if (process.env.TWILIO_ACCOUNT_SID && appt.patientPhone && !appt.patientPhone.startsWith('deleted')) {
          try {
            await sendSmsReminder({
              to: appt.patientPhone,
              patientName: appt.patientName,
              clinicName: center.name,
              dateTime: appt.dateTime
            });
            await Appointment.findByIdAndUpdate(appt._id, { smsReminderSent: true });
          } catch (smsErr) {
            console.error(`SMS reminder failed for appointment ${appt._id}:`, smsErr.message);
          }
        }
      }

      if (upcoming.length > 0) {
        console.log(`Reminder job: sent ${upcoming.length} reminders`);
      }
    } catch (err) {
      console.error('Reminder job error:', err);
    }
  });
  console.log('Appointment reminder cron job started (runs hourly)');
};

module.exports = { runReminderJob };
