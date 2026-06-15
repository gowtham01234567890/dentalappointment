const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');
const Appointment = require('../models/Appointment');
const Center = require('../models/Center');
const { protect, staff } = require('../middleware/authMiddleware');
const { sendStatusUpdate, sendRescheduleNotification, sendUpiPaymentIssue, sendPaymentConfirmed } = require('../services/emailService');
const { clinicLocalToUtc } = require('../utils/datetime');
const AuditLog = require('../models/AuditLog');

router.use(protect);
router.use(staff);

// GET /api/staff/appointments
router.get('/appointments', async (req, res) => {
  try {
    if (!req.user.center) return res.status(400).json({ message: 'No center assigned' });
    const { status, date } = req.query;
    let query = { center: req.user.center };
    if (status) query.status = status;
    if (date) {
      const dayStart = new Date(date);
      const dayEnd = new Date(date);
      dayEnd.setDate(dayEnd.getDate() + 1);
      query.dateTime = { $gte: dayStart, $lt: dayEnd };
    }
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;

    const [appointments, total] = await Promise.all([
      Appointment.find(query).sort({ dateTime: -1 }).skip(skip).limit(limit),
      Appointment.countDocuments(query)
    ]);
    res.json({
      appointments,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/staff/appointments — staff creates a booking (with optional cash payment)
const { createApptHandler } = require('../services/appointmentCreate');
router.post('/appointments', createApptHandler((req) => Center.findById(req.user.center)));

// PATCH /api/staff/appointments/:id/status
router.patch('/appointments/:id/status', [
  body('status').isIn(['CONFIRMED', 'CANCELLED']).withMessage('Staff can only CONFIRM or CANCEL'),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  try {
    const existing = await Appointment.findOne({ _id: req.params.id, center: req.user.center });
    if (!existing) return res.status(404).json({ message: 'Appointment not found' });
    const previousStatus = existing.status;

    if (req.body.status === 'CANCELLED' && !(req.body.cancellationReason || '').trim()) {
      return res.status(400).json({ message: 'A cancellation reason is required.' });
    }

    const update = { status: req.body.status };
    if (req.body.status === 'CANCELLED') {
      update.cancellationReason = req.body.cancellationReason.trim();
      update.cancelledBy = 'STAFF';
      update.cancelledByName = req.user.name;
      update.cancelledAt = new Date();
    }

    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, center: req.user.center },
      update,
      { new: true }
    );
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

    const center = await Center.findById(req.user.center);
    sendStatusUpdate({
      to: appointment.patientEmail,
      patientName: appointment.patientName,
      clinicName: center ? center.name : 'Your Clinic',
      dateTime: appointment.dateTime,
      status: req.body.status,
      cancellationReason: appointment.cancellationReason
    }).catch(e => console.error('Email error:', e));

    // Audit log (fire-and-forget)
    AuditLog.create({
      center: appointment.center,
      appointment: appointment._id,
      actor: req.user._id,
      action: 'STATUS_CHANGE',
      previousValue: previousStatus,
      newValue: req.body.status
    }).catch(() => {});

    require('../services/realtime').notifyAppointmentChange(appointment.center, appointment.patientEmail, { type: 'status', status: req.body.status });

    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/staff/appointments/:id/reschedule
router.patch('/appointments/:id/reschedule', async (req, res) => {
  try {
    const center = await Center.findById(req.user.center);
    if (!center) return res.status(404).json({ message: 'Center not found' });

    // Accept either a slot picker payload (date + slotTime) or a raw dateTime.
    const { date, slotTime } = req.body;
    let newDateTime;
    if (date && slotTime) {
      newDateTime = clinicLocalToUtc(date, slotTime, center.timezone || 'UTC');
    } else if (req.body.dateTime) {
      newDateTime = new Date(req.body.dateTime);
    } else {
      return res.status(400).json({ message: 'A date and time slot are required.' });
    }
    if (isNaN(newDateTime.getTime())) return res.status(400).json({ message: 'Invalid date/time.' });

    const conflict = await Appointment.findOne({
      center: req.user.center, dateTime: newDateTime,
      status: { $ne: 'CANCELLED' }, _id: { $ne: req.params.id }
    });
    if (conflict) return res.status(409).json({ message: 'That slot is already booked.' });

    const reason = (req.body.reason || '').trim();
    // Rescheduling must NOT auto-confirm — a pending booking stays pending until confirmed.
    const update = { dateTime: newDateTime, rescheduledBy: 'STAFF', rescheduledByName: req.user.name, rescheduledAt: new Date(), rescheduleReason: reason, reminderSent: false };
    if (slotTime) update.slotTime = slotTime;
    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, center: req.user.center },
      update,
      { new: true }
    );
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

    sendRescheduleNotification({
      to: appointment.patientEmail, patientName: appointment.patientName,
      clinicName: center ? center.name : 'Your Clinic', dateTime: appointment.dateTime, reason
    }).catch(e => console.error('Reschedule email error:', e));

    AuditLog.create({
      center: appointment.center, appointment: appointment._id, actor: req.user._id,
      action: 'RESCHEDULE', detail: `Rescheduled to ${appointment.dateTime.toISOString()}${reason ? ` — ${reason}` : ''}`
    }).catch(() => {});

    require('../services/realtime').notifyAppointmentChange(appointment.center, appointment.patientEmail, { type: 'reschedule' });

    res.json(appointment);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'That slot is already booked.' });
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/staff/appointments/:id/confirm-payment — mark a pending UPI/cash payment as received
router.patch('/appointments/:id/confirm-payment', async (req, res) => {
  try {
    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, center: req.user.center, paymentStatus: 'PENDING', status: { $ne: 'CANCELLED' } },
      { paymentStatus: 'PAID', paymentRejected: false, paymentVerifiedBy: req.user.name, paymentVerifiedByRole: 'STAFF', paymentVerifiedAt: new Date() },
      { new: true }
    );
    if (!appointment) return res.status(404).json({ message: 'No pending payment to confirm (it may be already paid or cancelled).' });
    const payCenter = await Center.findById(req.user.center);
    AuditLog.create({ center: appointment.center, appointment: appointment._id, actor: req.user._id, action: 'PAYMENT_CONFIRMED', detail: `${appointment.paymentMethod || 'Payment'} confirmed${appointment.paymentReference ? ` — ref ${appointment.paymentReference}` : ''}` }).catch(() => {});
    sendPaymentConfirmed({ to: appointment.patientEmail, patientName: appointment.patientName, clinicName: payCenter ? payCenter.name : 'Your Clinic', dateTime: appointment.dateTime, amount: appointment.paymentAmount, method: appointment.paymentMethod, reference: appointment.paymentReference }).catch(e => console.error('Payment confirmed email error:', e));
    require('../services/realtime').notifyAppointmentChange(appointment.center, appointment.patientEmail, { type: 'payment' });
    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/staff/appointments/:id/reject-payment — UTR couldn't be verified; ask the patient to re-submit
router.patch('/appointments/:id/reject-payment', async (req, res) => {
  try {
    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, center: req.user.center, paymentStatus: 'PENDING', paymentMethod: 'UPI', status: { $ne: 'CANCELLED' } },
      { paymentRejected: true },
      { new: true }
    );
    if (!appointment) return res.status(404).json({ message: 'No pending UPI payment to reject.' });
    const center = await Center.findById(req.user.center);
    AuditLog.create({ center: appointment.center, appointment: appointment._id, actor: req.user._id, action: 'PAYMENT_REJECTED', detail: `UPI ref ${appointment.paymentReference || '(none)'} not verified` }).catch(() => {});
    sendUpiPaymentIssue({ to: appointment.patientEmail, patientName: appointment.patientName, clinicName: center ? center.name : 'Your Clinic', dateTime: appointment.dateTime, reference: appointment.paymentReference }).catch(e => console.error('UPI issue email error:', e));
    require('../services/realtime').notifyAppointmentChange(appointment.center, appointment.patientEmail, { type: 'payment_rejected' });
    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/staff/center
router.get('/center', async (req, res) => {
  try {
    const center = await Center.findById(req.user.center);
    if (!center) return res.status(404).json({ message: 'Center not found' });
    res.json(center);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/staff/stats
router.get('/stats', async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const [total, todayCount, pending, confirmed] = await Promise.all([
      Appointment.countDocuments({ center: req.user.center }),
      Appointment.countDocuments({ center: req.user.center, dateTime: { $gte: today, $lt: tomorrow } }),
      Appointment.countDocuments({ center: req.user.center, status: 'PENDING' }),
      Appointment.countDocuments({ center: req.user.center, status: 'CONFIRMED' }),
    ]);

    res.json({ total, todayCount, pending, confirmed });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
