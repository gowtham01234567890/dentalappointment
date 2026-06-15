const cron = require('node-cron');
const Appointment = require('../models/Appointment');
const ComplianceLog = require('../models/ComplianceLog');
const { RETENTION_DAYS } = require('../config/compliance');

// Data minimisation: once a CANCELLED appointment is older than the retention
// window, the patient's identifying details are no longer needed, so we scrub
// them — keeping only non-identifying fields (date, status, service) for the
// clinic's own statistics. Active/upcoming/confirmed/completed records are kept.
const runRetention = async () => {
  try {
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);

    const result = await Appointment.updateMany(
      {
        status: 'CANCELLED',
        dateTime: { $lt: cutoff },
        patientEmail: { $ne: 'deleted@anonymized.invalid' }, // not already scrubbed
      },
      {
        patientName: '[Anonymised]',
        patientEmail: 'deleted@anonymized.invalid',
        patientPhone: '0000000000',
        patientUser: null,
        notes: '',
        cancellationReason: '',
        cancelledByName: '',
      }
    );

    if (result.modifiedCount > 0) {
      console.log(`[retention] Anonymised ${result.modifiedCount} cancelled appointment(s) older than ${RETENTION_DAYS} days`);
      ComplianceLog.create({
        action: 'DATA_ERASURE',
        detail: `Retention job anonymised ${result.modifiedCount} cancelled appointments older than ${RETENTION_DAYS} days`,
      }).catch(() => {});
    }
  } catch (err) {
    console.error('[retention] error:', err.message);
  }
};

// Run daily at 03:00 server time, plus once shortly after boot.
const startRetentionJob = () => {
  cron.schedule('0 3 * * *', runRetention);
  setTimeout(runRetention, 30 * 1000);
};

module.exports = { startRetentionJob, runRetention };
