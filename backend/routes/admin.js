const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');
const Center = require('../models/Center');
const User = require('../models/User');
const Appointment = require('../models/Appointment');
const WorkingHours = require('../models/WorkingHours');
const ServiceType = require('../models/ServiceType');
const bcrypt = require('bcrypt');
const { protect, admin } = require('../middleware/authMiddleware');
const { sendStatusUpdate, sendRescheduleNotification, sendUpiPaymentIssue, sendPaymentConfirmed } = require('../services/emailService');
const AuditLog = require('../models/AuditLog');
const Webhook = require('../models/Webhook');
const StaffSchedule = require('../models/StaffSchedule');
const BlockedDate = require('../models/BlockedDate');
const crypto = require('crypto');
const { fireWebhooks } = require('../services/webhookService');
const { clinicLocalToUtc } = require('../utils/datetime');

router.use(protect);
router.use(admin);

const handleValidation = (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  return null;
};

// POST /api/admin/center — Create or update center
router.post('/center', [
  body('name').notEmpty().withMessage('Clinic name is required'),
], async (req, res) => {
  const err = handleValidation(req, res);
  if (err) return;

  const { name, address, contactPhone, contactEmail, timezone, upiId, upiName } = req.body;
  const generateSlug = (n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');

  try {
    let center = await Center.findOne({ admin: req.user._id });

    if (center) {
      center.name = name || center.name;
      center.address = address;
      center.contactPhone = contactPhone;
      center.contactEmail = contactEmail;
      if (timezone) center.timezone = timezone;
      if (upiId !== undefined) center.upiId = (upiId || '').trim();
      if (upiName !== undefined) center.upiName = (upiName || '').trim();
      if (!center.slug) center.slug = generateSlug(center.name) + '-' + Math.random().toString(36).substring(2, 6);
      await center.save();
    } else {
      const slug = generateSlug(name) + '-' + Math.random().toString(36).substring(2, 6);
      center = await Center.create({ name, slug, address, contactPhone, contactEmail, timezone, upiId: (upiId || '').trim() || undefined, upiName: (upiName || '').trim() || undefined, admin: req.user._id });
      await WorkingHours.create({ center: center._id });
    }
    res.json(center);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/center
router.get('/center', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    if (!center.slug) {
      const generateSlug = (n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
      center.slug = generateSlug(center.name) + '-' + Math.random().toString(36).substring(2, 6);
      await center.save();
    }
    res.json(center);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/appointments
router.get('/appointments', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const { status, date } = req.query;
    let query = { center: center._id };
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
      Appointment.find(query).populate('serviceType', 'name color durationMins price').sort({ dateTime: -1 }).skip(skip).limit(limit),
      Appointment.countDocuments(query)
    ]);
    res.json({ appointments, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/admin/appointments — admin creates a booking (with optional cash payment)
const { createApptHandler } = require('../services/appointmentCreate');
router.post('/appointments', createApptHandler((req) => Center.findOne({ admin: req.user._id })));

// PATCH /api/admin/appointments/:id/status
router.patch('/appointments/:id/status', [
  body('status').isIn(['PENDING', 'CONFIRMED', 'CANCELLED']).withMessage('Invalid status'),
], async (req, res) => {
  const err = handleValidation(req, res);
  if (err) return;

  try {
    const center = await Center.findOne({ admin: req.user._id });
    const existing = await Appointment.findOne({ _id: req.params.id, center: center._id });
    if (!existing) return res.status(404).json({ message: 'Appointment not found' });
    const previousStatus = existing.status;

    // A cancellation reason is required when cancelling
    if (req.body.status === 'CANCELLED' && !(req.body.cancellationReason || '').trim()) {
      return res.status(400).json({ message: 'A cancellation reason is required.' });
    }

    const update = { status: req.body.status };
    if (req.body.status === 'CANCELLED') {
      update.cancellationReason = req.body.cancellationReason.trim();
      update.cancelledBy = 'ADMIN';
      update.cancelledByName = req.user.name;
      update.cancelledAt = new Date();
    }

    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, center: center._id },
      update,
      { new: true }
    );
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

    sendStatusUpdate({
      to: appointment.patientEmail,
      patientName: appointment.patientName,
      clinicName: center.name,
      dateTime: appointment.dateTime,
      status: req.body.status,
      cancellationReason: appointment.cancellationReason
    }).catch(e => console.error('Email error:', e));

    AuditLog.create({
      center: center._id, appointment: appointment._id, actor: req.user._id,
      action: 'STATUS_CHANGE', previousValue: previousStatus, newValue: req.body.status
    }).catch(() => {});

    const eventMap = { CONFIRMED: 'appointment.confirmed', CANCELLED: 'appointment.cancelled' };
    if (eventMap[req.body.status]) {
      fireWebhooks(center._id, eventMap[req.body.status], {
        appointmentId: appointment._id, status: req.body.status
      }).catch(() => {});
    }

    require('../services/realtime').notifyAppointmentChange(center._id, appointment.patientEmail, { type: 'status', status: req.body.status });

    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/admin/appointments/:id/reschedule
router.patch('/appointments/:id/reschedule', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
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
      center: center._id,
      dateTime: newDateTime,
      status: { $ne: 'CANCELLED' },
      _id: { $ne: req.params.id }
    });
    if (conflict) return res.status(409).json({ message: 'That slot is already booked.' });

    const reschedReason = (req.body.reason || '').trim();
    // Rescheduling must NOT auto-confirm — a pending booking stays pending until confirmed.
    const update = { dateTime: newDateTime, rescheduledBy: 'ADMIN', rescheduledByName: req.user.name, rescheduledAt: new Date(), rescheduleReason: reschedReason, reminderSent: false };
    if (slotTime) update.slotTime = slotTime;
    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, center: center._id },
      update,
      { new: true }
    );
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

    AuditLog.create({
      center: center._id, appointment: appointment._id, actor: req.user._id,
      action: 'RESCHEDULE', detail: `Rescheduled to ${appointment.dateTime.toISOString()}${reschedReason ? ` — ${reschedReason}` : ''}`
    }).catch(() => {});

    sendRescheduleNotification({
      to: appointment.patientEmail,
      patientName: appointment.patientName,
      clinicName: center.name,
      dateTime: appointment.dateTime,
      reason: reschedReason
    }).catch(e => console.error('Reschedule email error:', e));

    fireWebhooks(center._id, 'appointment.rescheduled', {
      appointmentId: appointment._id, dateTime: appointment.dateTime, status: appointment.status
    }).catch(() => {});

    require('../services/realtime').notifyAppointmentChange(center._id, appointment.patientEmail, { type: 'reschedule' });

    res.json(appointment);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'That slot is already booked.' });
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/admin/appointments/:id/confirm-payment — mark a pending UPI/cash payment as received
router.patch('/appointments/:id/confirm-payment', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, center: center._id, paymentStatus: 'PENDING', status: { $ne: 'CANCELLED' } },
      { paymentStatus: 'PAID', paymentRejected: false, paymentVerifiedBy: req.user.name, paymentVerifiedByRole: 'ADMIN', paymentVerifiedAt: new Date() },
      { new: true }
    );
    if (!appointment) return res.status(404).json({ message: 'No pending payment to confirm (it may be already paid or cancelled).' });
    AuditLog.create({ center: center._id, appointment: appointment._id, actor: req.user._id, action: 'PAYMENT_CONFIRMED', detail: `${appointment.paymentMethod || 'Payment'} confirmed${appointment.paymentReference ? ` — ref ${appointment.paymentReference}` : ''}` }).catch(() => {});
    sendPaymentConfirmed({ to: appointment.patientEmail, patientName: appointment.patientName, clinicName: center.name, dateTime: appointment.dateTime, amount: appointment.paymentAmount, method: appointment.paymentMethod, reference: appointment.paymentReference }).catch(e => console.error('Payment confirmed email error:', e));
    require('../services/realtime').notifyAppointmentChange(center._id, appointment.patientEmail, { type: 'payment' });
    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/admin/appointments/:id/reject-payment — UTR couldn't be verified; ask the patient to re-submit
router.patch('/appointments/:id/reject-payment', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, center: center._id, paymentStatus: 'PENDING', paymentMethod: 'UPI', status: { $ne: 'CANCELLED' } },
      { paymentRejected: true },
      { new: true }
    );
    if (!appointment) return res.status(404).json({ message: 'No pending UPI payment to reject.' });
    AuditLog.create({ center: center._id, appointment: appointment._id, actor: req.user._id, action: 'PAYMENT_REJECTED', detail: `UPI ref ${appointment.paymentReference || '(none)'} not verified` }).catch(() => {});
    sendUpiPaymentIssue({ to: appointment.patientEmail, patientName: appointment.patientName, clinicName: center.name, dateTime: appointment.dateTime, reference: appointment.paymentReference }).catch(e => console.error('UPI issue email error:', e));
    require('../services/realtime').notifyAppointmentChange(center._id, appointment.patientEmail, { type: 'payment_rejected' });
    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/admin/staff
router.post('/staff', [
  body('name').notEmpty().withMessage('Name is required'),
  body('email').isEmail().withMessage('Valid email required'),
  body('password').isLength({ min: 6 }).withMessage('Password min 6 characters'),
], async (req, res) => {
  const err = handleValidation(req, res);
  if (err) return;

  const { name, password } = req.body;
  const email = req.body.email.toLowerCase().trim();
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Create a center first' });
    if (await User.findOne({ email })) return res.status(400).json({ message: 'User already exists' });
    const hashedPassword = await bcrypt.hash(password, 10);
    const staffUser = await User.create({ name, email, password: hashedPassword, role: 'STAFF', center: center._id });
    res.status(201).json({ _id: staffUser._id, name: staffUser.name, email: staffUser.email });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/staff
router.get('/staff', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const staffList = await User.find({ center: center._id, role: 'STAFF' }).select('-password');
    res.json(staffList);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/admin/staff/:id — update name, email, optional new password
router.patch('/staff/:id', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const staff = await User.findOne({ _id: req.params.id, center: center._id, role: 'STAFF' });
    if (!staff) return res.status(404).json({ message: 'Staff member not found' });

    const { name, email, password } = req.body;
    if (name !== undefined) {
      if (!name.trim()) return res.status(400).json({ message: 'Name cannot be empty' });
      staff.name = name.trim();
    }
    if (email !== undefined) {
      const cleanEmail = email.toLowerCase().trim();
      if (!/\S+@\S+\.\S+/.test(cleanEmail)) return res.status(400).json({ message: 'Valid email required' });
      const existing = await User.findOne({ email: cleanEmail, _id: { $ne: staff._id } });
      if (existing) return res.status(400).json({ message: 'Another user already uses this email' });
      staff.email = cleanEmail;
    }
    if (password) {
      if (password.length < 6) return res.status(400).json({ message: 'Password min 6 characters' });
      staff.password = await bcrypt.hash(password, 10);
    }

    await staff.save();
    res.json({ _id: staff._id, name: staff.name, email: staff.email });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// DELETE /api/admin/staff/:id
router.delete('/staff/:id', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    await User.findOneAndDelete({ _id: req.params.id, center: center._id, role: 'STAFF' });
    res.json({ message: 'Staff removed' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/staff/:id/schedule
router.get('/staff/:id/schedule', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    // Verify staff belongs to this center
    const staffMember = await User.findOne({ _id: req.params.id, center: center._id, role: 'STAFF' });
    if (!staffMember) return res.status(404).json({ message: 'Staff member not found' });

    const schedule = await StaffSchedule.findOne({ staff: req.params.id });
    res.json(schedule || null);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PUT /api/admin/staff/:id/schedule
router.put('/staff/:id/schedule', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    // Verify staff belongs to this center
    const staffMember = await User.findOne({ _id: req.params.id, center: center._id, role: 'STAFF' });
    if (!staffMember) return res.status(404).json({ message: 'Staff member not found' });

    const days = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];
    for (const day of days) {
      const d = req.body[day];
      if (d && d.enabled && d.start && d.end) {
        const [sh, sm] = d.start.split(':').map(Number);
        const [eh, em] = d.end.split(':').map(Number);
        if (sh * 60 + sm >= eh * 60 + em) {
          return res.status(400).json({ message: `${day.charAt(0).toUpperCase() + day.slice(1)}: end time must be after start time.` });
        }
      }
    }

    const schedule = await StaffSchedule.findOneAndUpdate(
      { staff: req.params.id },
      { ...req.body, staff: req.params.id, center: center._id },
      { new: true, upsert: true }
    );
    res.json(schedule);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/working-hours
router.get('/working-hours', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    let wh = await WorkingHours.findOne({ center: center._id });
    if (!wh) wh = await WorkingHours.create({ center: center._id });
    res.json(wh);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PUT /api/admin/working-hours
router.put('/working-hours', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const days = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];
    for (const day of days) {
      const d = req.body[day];
      if (d && d.enabled && d.start && d.end) {
        const [sh, sm] = d.start.split(':').map(Number);
        const [eh, em] = d.end.split(':').map(Number);
        if (sh * 60 + sm >= eh * 60 + em) {
          return res.status(400).json({ message: `${day.charAt(0).toUpperCase() + day.slice(1)}: end time must be after start time.` });
        }
      }
    }
    const slotDurationMins = req.body.slotDurationMins ? parseInt(req.body.slotDurationMins) : undefined;
    if (slotDurationMins && (slotDurationMins < 5 || slotDurationMins > 480)) {
      return res.status(400).json({ message: 'Slot duration must be between 5 and 480 minutes.' });
    }

    const wh = await WorkingHours.findOneAndUpdate(
      { center: center._id },
      { ...req.body },
      { new: true, upsert: true }
    );
    res.json(wh);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/stats
router.get('/stats', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const [total, pending, confirmed, cancelled, staffCount] = await Promise.all([
      Appointment.countDocuments({ center: center._id }),
      Appointment.countDocuments({ center: center._id, status: 'PENDING' }),
      Appointment.countDocuments({ center: center._id, status: 'CONFIRMED' }),
      Appointment.countDocuments({ center: center._id, status: 'CANCELLED' }),
      User.countDocuments({ center: center._id, role: 'STAFF' }),
    ]);

    res.json({ total, pending, confirmed, cancelled, staffCount });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/analytics
router.get('/analytics', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const { range = '30', from, to } = req.query;
    let dateFilter;
    if (from || to) {
      dateFilter = {};
      if (from) dateFilter.$gte = new Date(from + 'T00:00:00.000Z');
      if (to)   dateFilter.$lte = new Date(to   + 'T23:59:59.999Z');
    } else {
      const days = parseInt(range) || 30;
      dateFilter = { $gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) };
    }

    const appointments = await Appointment.find({
      center: center._id,
      dateTime: dateFilter
    }).select('dateTime status serviceType').populate('serviceType', 'name');

    // Daily counts
    const dailyMap = {};
    appointments.forEach(a => {
      const day = new Date(a.dateTime).toISOString().split('T')[0];
      if (!dailyMap[day]) dailyMap[day] = { date: day, total: 0, confirmed: 0, cancelled: 0 };
      dailyMap[day].total++;
      if (a.status === 'CONFIRMED') dailyMap[day].confirmed++;
      if (a.status === 'CANCELLED') dailyMap[day].cancelled++;
    });

    // Busiest days of week
    const dayOfWeekCounts = Array(7).fill(0);
    appointments.filter(a => a.status !== 'CANCELLED').forEach(a => {
      dayOfWeekCounts[new Date(a.dateTime).getDay()]++;
    });

    // Top services
    const serviceMap = {};
    appointments.forEach(a => {
      const name = a.serviceType?.name || 'General';
      serviceMap[name] = (serviceMap[name] || 0) + 1;
    });
    const topServices = Object.entries(serviceMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, count]) => ({ name, count }));

    // Status breakdown
    const total = appointments.length;
    const cancelled = appointments.filter(a => a.status === 'CANCELLED').length;
    const confirmed = appointments.filter(a => a.status === 'CONFIRMED').length;
    const pending = appointments.filter(a => a.status === 'PENDING').length;
    // Cancellation rate (cancelled / total)
    const cancellationRate = total > 0 ? Math.round((cancelled / total) * 100) : 0;

    res.json({
      daily: Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date)),
      dayOfWeek: dayOfWeekCounts,
      topServices,
      cancellationRate,
      noShowRate: cancellationRate, // backwards-compat alias
      total,
      confirmed,
      pending,
      cancelled
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/payments — online payments collected (paymentStatus PAID)
router.get('/payments', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const { from, to } = req.query;
    const query = { center: center._id, paymentStatus: 'PAID' };
    if (from || to) {
      query.createdAt = {};
      if (from) query.createdAt.$gte = new Date(from + 'T00:00:00.000Z');
      if (to)   query.createdAt.$lte = new Date(to   + 'T23:59:59.999Z');
    }

    const payments = await Appointment.find(query)
      .populate('serviceType', 'name price')
      .sort({ createdAt: -1 });

    const amountOf = (a) => a.paymentAmount ?? a.serviceType?.price ?? 0;
    const total = payments.reduce((s, a) => s + amountOf(a), 0);
    const cashTotal = payments.filter(a => a.paymentMethod === 'CASH').reduce((s, a) => s + amountOf(a), 0);
    const upiTotal = payments.filter(a => a.paymentMethod === 'UPI').reduce((s, a) => s + amountOf(a), 0);
    const onlineTotal = payments.filter(a => a.paymentMethod !== 'CASH' && a.paymentMethod !== 'UPI').reduce((s, a) => s + amountOf(a), 0);

    res.json({
      total,
      onlineTotal,
      cashTotal,
      upiTotal,
      count: payments.length,
      payments: payments.map(a => ({
        _id: a._id,
        patientName: a.patientName,
        patientEmail: a.patientEmail,
        serviceName: a.serviceType?.name || 'General',
        amount: amountOf(a),
        method: a.paymentMethod || 'ONLINE',
        paymentId: a.paymentId,
        paymentOrderId: a.paymentOrderId,
        reference: a.paymentReference,
        dateTime: a.dateTime,
        paidAt: a.createdAt,
        status: a.status,
      }))
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/services
router.get('/services', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const services = await ServiceType.find({ center: center._id, isActive: true });
    res.json(services);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/admin/services
router.post('/services', async (req, res) => {
  const { name, durationMins, color, price, requiresPayment } = req.body;
  if (!name) return res.status(400).json({ message: 'Service name is required' });
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Create a center first' });
    const service = await ServiceType.create({ center: center._id, name, durationMins: durationMins || 30, color, price, requiresPayment: !!requiresPayment });
    res.status(201).json(service);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/admin/services/:id — update a service
router.patch('/services/:id', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const service = await ServiceType.findOne({ _id: req.params.id, center: center._id });
    if (!service) return res.status(404).json({ message: 'Service not found' });

    const { name, durationMins, color, price, requiresPayment } = req.body;
    if (name !== undefined) {
      if (!name.trim()) return res.status(400).json({ message: 'Service name is required' });
      service.name = name.trim();
    }
    if (durationMins !== undefined) service.durationMins = Number(durationMins) || service.durationMins;
    if (color !== undefined) service.color = color;
    if (price !== undefined) service.price = Number(price) || 0;
    if (requiresPayment !== undefined) service.requiresPayment = !!requiresPayment;

    await service.save();
    res.json(service);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// DELETE /api/admin/services/:id
router.delete('/services/:id', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    await ServiceType.findOneAndUpdate({ _id: req.params.id, center: center._id }, { isActive: false });
    res.json({ message: 'Service removed' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/audit
router.get('/audit', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const query = { center: center._id };
    if (req.query.appointmentId) query.appointment = req.query.appointmentId;
    const logs = await AuditLog.find(query).populate('actor', 'name role').sort({ createdAt: -1 }).limit(100);
    res.json(logs);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/admin/appointments/:id/notes
router.patch('/appointments/:id/notes', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, center: center._id },
      { adminNotes: req.body.adminNotes || '' },
      { new: true }
    );
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });
    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/webhooks
router.get('/webhooks', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const webhooks = await Webhook.find({ center: center._id });
    res.json(webhooks);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/admin/webhooks
router.post('/webhooks', async (req, res) => {
  const { url, events } = req.body;
  if (!url || !events?.length) return res.status(400).json({ message: 'URL and at least one event are required' });
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const secret = crypto.randomBytes(20).toString('hex');
    const webhook = await Webhook.create({ center: center._id, url, events, secret });
    res.status(201).json(webhook);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// DELETE /api/admin/webhooks/:id
router.delete('/webhooks/:id', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    await Webhook.findOneAndDelete({ _id: req.params.id, center: center._id });
    res.json({ message: 'Webhook removed' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/admin/blocked-dates
router.get('/blocked-dates', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const blocked = await BlockedDate.find({ center: center._id }).sort({ date: 1 });
    res.json(blocked);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/admin/blocked-dates
router.post('/blocked-dates', [
  body('date').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('Valid date required (YYYY-MM-DD)'),
], async (req, res) => {
  const err = handleValidation(req, res);
  if (err) return;
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const { date, reason } = req.body;
    const blocked = await BlockedDate.findOneAndUpdate(
      { center: center._id, date },
      { center: center._id, date, reason: reason || '' },
      { upsert: true, new: true }
    );
    res.status(201).json(blocked);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/admin/blocked-dates/:id
router.delete('/blocked-dates/:id', async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });
    await BlockedDate.findOneAndDelete({ _id: req.params.id, center: center._id });
    res.json({ message: 'Unblocked' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
