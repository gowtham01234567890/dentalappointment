const express = require('express');
const router = express.Router();
const Appointment = require('../models/Appointment');
const User = require('../models/User');
const WorkingHours = require('../models/WorkingHours');
const { protect } = require('../middleware/authMiddleware');
const { sendRescheduleNotification, sendStatusUpdate } = require('../services/emailService');

router.use(protect);

const patientOnly = (req, res, next) => {
  if (req.user && req.user.role === 'PATIENT') return next();
  res.status(401).json({ message: 'Not authorized as patient' });
};
router.use(patientOnly);

// GET /api/patient/appointments
router.get('/appointments', async (req, res) => {
  try {
    const appointments = await Appointment.find({
      $or: [{ patientUser: req.user._id }, { patientEmail: req.user.email }]
    }).populate('center', 'name address contactPhone contactEmail').sort({ dateTime: -1 });
    res.json(appointments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/patient/appointments/:id/cancel
router.patch('/appointments/:id/cancel', async (req, res) => {
  try {
    if (!(req.body.cancellationReason || '').trim()) {
      return res.status(400).json({ message: 'A cancellation reason is required.' });
    }
    const appointment = await Appointment.findOne({
      _id: req.params.id,
      $or: [{ patientUser: req.user._id }, { patientEmail: req.user.email }],
      status: { $in: ['PENDING', 'CONFIRMED'] },
      dateTime: { $gt: new Date() }
    }).populate('center', 'name');
    if (!appointment) {
      return res.status(404).json({ message: 'Appointment not found or cannot be cancelled.' });
    }
    appointment.status = 'CANCELLED';
    appointment.cancellationReason = req.body.cancellationReason.trim();
    appointment.cancelledBy = 'PATIENT';
    appointment.cancelledByName = appointment.patientName;
    appointment.cancelledAt = new Date();
    await appointment.save();

    // Email the patient a cancellation confirmation
    sendStatusUpdate({
      to: appointment.patientEmail,
      patientName: appointment.patientName,
      clinicName: appointment.center?.name || 'Your Clinic',
      dateTime: appointment.dateTime,
      status: 'CANCELLED',
      cancellationReason: appointment.cancellationReason,
    }).catch(e => console.error('Email error:', e));

    require('../services/realtime').notifyAppointmentChange(appointment.center?._id || appointment.center, appointment.patientEmail, { type: 'cancelled', by: 'PATIENT' });

    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/patient/appointments/:id/reschedule
router.patch('/appointments/:id/reschedule', async (req, res) => {
  try {
    const { date, slotTime } = req.body;
    if (!date || !slotTime) return res.status(400).json({ message: 'Date and slot time are required.' });

    const appointment = await Appointment.findOne({
      _id: req.params.id,
      patientUser: req.user._id,
      status: { $in: ['PENDING', 'CONFIRMED'] },
      dateTime: { $gt: new Date() }
    }).populate('center');

    if (!appointment) return res.status(404).json({ message: 'Appointment not found or cannot be rescheduled.' });

    // Check slot is not already taken
    const [h, rest] = slotTime.split(':');
    const [m, meridiem] = rest ? rest.split(' ') : ['00', 'AM'];
    let hour = parseInt(h);
    if (meridiem === 'PM' && hour !== 12) hour += 12;
    if (meridiem === 'AM' && hour === 12) hour = 0;
    const [y, mo, d] = date.split('-').map(Number);
    const newDateTime = new Date(y, mo - 1, d, hour, parseInt(m || 0));

    const conflict = await Appointment.findOne({
      center: appointment.center._id,
      dateTime: newDateTime,
      status: { $in: ['PENDING', 'CONFIRMED'] },
      _id: { $ne: appointment._id }
    });
    if (conflict) return res.status(409).json({ message: 'That slot is already booked. Please choose another time.' });

    const oldDateTime = appointment.dateTime;
    appointment.dateTime = newDateTime;
    appointment.slotTime = slotTime;
    appointment.reminderSent = false;
    appointment.rescheduledBy = 'PATIENT';
    appointment.rescheduledByName = appointment.patientName;
    appointment.rescheduledAt = new Date();
    await appointment.save();

    sendRescheduleNotification({
      to: appointment.patientEmail,
      patientName: appointment.patientName,
      clinicName: appointment.center.name,
      oldDate: oldDateTime.toDateString(),
      oldTime: new Date(oldDateTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      newDate: newDateTime.toDateString(),
      newTime: slotTime,
    }).catch(() => {});

    require('../services/realtime').notifyAppointmentChange(appointment.center?._id || appointment.center, appointment.patientEmail, { type: 'reschedule', by: 'PATIENT' });

    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/patient/appointments/:id/payment-reference — patient corrects/updates their UPI UTR
router.patch('/appointments/:id/payment-reference', async (req, res) => {
  try {
    const utr = (req.body.reference || '').trim();
    if (!/^\d{12}$/.test(utr)) return res.status(400).json({ message: 'Enter a valid 12-digit UPI reference (UTR) number.' });
    const appointment = await Appointment.findOne({
      _id: req.params.id,
      $or: [{ patientUser: req.user._id }, { patientEmail: req.user.email }],
      paymentMethod: 'UPI', paymentStatus: 'PENDING', status: { $ne: 'CANCELLED' }
    }).populate('center', 'name');
    if (!appointment) return res.status(404).json({ message: 'No pending UPI payment found for this appointment.' });

    appointment.paymentReference = utr;
    appointment.paymentRejected = false;
    await appointment.save();

    require('../services/realtime').notifyAppointmentChange(appointment.center?._id || appointment.center, appointment.patientEmail, { type: 'payment_resubmitted' });
    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/patient/profile
router.get('/profile', async (req, res) => {
  res.json({ _id: req.user._id, name: req.user.name, email: req.user.email, role: req.user.role });
});

// GET /api/patient/export — authenticated JSON download of all patient data
router.get('/export', async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('-password -passwordResetToken -passwordResetExpires -emailVerifyToken -emailVerifyExpires');
    const appointments = await Appointment.find({
      $or: [{ patientUser: req.user._id }, { patientEmail: req.user.email }]
    }).populate('center', 'name address contactPhone');

    const exportData = {
      exportedAt: new Date().toISOString(),
      account: user,
      appointments
    };

    const { log, clientIp } = require('../services/complianceLog');
    log({ action: 'DATA_EXPORT', actor: req.user._id, actorEmail: req.user.email, targetType: 'User', targetId: req.user._id, ip: clientIp(req), detail: `Exported ${appointments.length} appointments` });

    res.setHeader('Content-Disposition', `attachment; filename="my-toothsync-data-${Date.now()}.json"`);
    res.setHeader('Content-Type', 'application/json');
    res.send(JSON.stringify(exportData, null, 2));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// DELETE /api/patient/data — anonymize and delete patient account (GDPR right to erasure)
router.delete('/data', async (req, res) => {
  try {
    const email = req.user.email;

    // Anonymize appointments linked by user ID
    await Appointment.updateMany(
      { patientUser: req.user._id },
      {
        patientName: '[Deleted User]',
        patientEmail: 'deleted@anonymized.invalid',
        patientPhone: '0000000000',
        patientUser: null,
        notes: ''
      }
    );

    // Anonymize appointments linked by email only (booked without login)
    await Appointment.updateMany(
      { patientEmail: email, patientUser: null },
      {
        patientName: '[Deleted User]',
        patientEmail: 'deleted@anonymized.invalid',
        patientPhone: '0000000000',
        notes: ''
      }
    );

    // Delete user account
    await User.findByIdAndDelete(req.user._id);

    const { log, clientIp } = require('../services/complianceLog');
    log({ action: 'DATA_ERASURE', actorEmail: email, targetType: 'User', targetId: req.user._id, ip: clientIp(req), detail: 'Account deleted + appointments anonymised (patient request)' });

    res.json({ message: 'Your account and personal data have been deleted. Appointment records have been anonymized.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
