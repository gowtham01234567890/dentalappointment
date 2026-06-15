const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');
const Center = require('../models/Center');
const Appointment = require('../models/Appointment');
const WorkingHours = require('../models/WorkingHours');
const ServiceType = require('../models/ServiceType');
const User = require('../models/User');
const StaffSchedule = require('../models/StaffSchedule');
const BlockedDate = require('../models/BlockedDate');
const { sendAppointmentConfirmation } = require('../services/emailService');
const { bookingLimiter } = require('../middleware/rateLimitMiddleware');
const { fireWebhooks } = require('../services/webhookService');

const handleValidation = (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  return null;
};

// Convert "YYYY-MM-DD" + "HH:MM" in a given IANA timezone to a UTC Date.
// Works without any external library using the "double-parse" trick.
function clinicLocalToUtc(dateStr, timeStr, timezone) {
  const ref = new Date(`${dateStr}T${timeStr}:00Z`);
  const inTzStr = new Intl.DateTimeFormat('sv', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).format(ref).replace(' ', 'T');
  const inTzUtc = new Date(inTzStr + 'Z');
  return new Date(2 * ref.getTime() - inTzUtc.getTime());
}

const resolveCenter = async (req) => {
  const centerId = req.query.centerId || req.body.centerId;
  if (!centerId) return null;
  if (centerId.match(/^[0-9a-fA-F]{24}$/)) return await Center.findById(centerId);
  return await Center.findOne({ slug: centerId });
};

// GET /api/public/services?centerId=xxx
router.get('/services', async (req, res) => {
  try {
    const center = await resolveCenter(req);
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const services = await ServiceType.find({ center: center._id, isActive: true });
    res.json(services);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/public/center?centerId=xxx
router.get('/center', async (req, res) => {
  try {
    const center = await resolveCenter(req);
    if (!center) return res.status(404).json({ message: 'Center not found' });
    const workingHours = await WorkingHours.findOne({ center: center._id });
    // Only expose public-safe fields (never the internal `admin` reference)
    res.json({
      _id: center._id,
      name: center.name,
      slug: center.slug,
      address: center.address,
      contactPhone: center.contactPhone,
      contactEmail: center.contactEmail,
      timezone: center.timezone,
      upiId: center.upiId || '',
      upiName: center.upiName || center.name,
      upiEnabled: !!center.upiId,
      workingHours: workingHours || null,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/public/availability?centerId=xxx&date=YYYY-MM-DD
router.get('/availability', async (req, res) => {
  try {
    const center = await resolveCenter(req);
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const { date, staffId } = req.query;
    if (!date) return res.status(400).json({ message: 'date query param is required' });

    const timezone = center.timezone || 'UTC';

    // Determine day of week in clinic's timezone
    const dateParts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'long'
    }).formatToParts(new Date(date + 'T12:00:00Z'));
    const weekdayName = dateParts.find(p => p.type === 'weekday').value.toLowerCase();

    // Use staff's own schedule if staffId provided and schedule exists; fall back to clinic hours
    let dayConfig;
    let slotDuration;
    if (staffId) {
      const staffSchedule = await StaffSchedule.findOne({ staff: staffId, center: center._id });
      if (staffSchedule) {
        dayConfig = staffSchedule[weekdayName];
        slotDuration = staffSchedule.slotDurationMins || 30;
      }
    }

    if (!dayConfig) {
      const wh = await WorkingHours.findOne({ center: center._id });
      dayConfig = wh ? wh[weekdayName] : { enabled: true, start: '09:00', end: '17:00' };
      slotDuration = wh ? wh.slotDurationMins : 30;
    }

    const { serviceTypeId } = req.query;
    let effectiveSlotDuration = slotDuration;
    if (serviceTypeId) {
      const svc = await ServiceType.findById(serviceTypeId);
      if (svc) effectiveSlotDuration = svc.durationMins;
    }

    if (!dayConfig || !dayConfig.enabled) return res.json({ slots: [], slotDurationMins: effectiveSlotDuration, blocked: false });

    // Check if date is blocked (holiday/closure)
    const blockedEntry = await BlockedDate.findOne({ center: center._id, date });
    if (blockedEntry) return res.json({ slots: [], slotDurationMins: effectiveSlotDuration, blocked: true, reason: blockedEntry.reason });

    const [startH, startM] = dayConfig.start.split(':').map(Number);
    const [endH, endM] = dayConfig.end.split(':').map(Number);
    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    const allSlots = [];
    for (let m = startMinutes; m + effectiveSlotDuration <= endMinutes; m += effectiveSlotDuration) {
      const h = Math.floor(m / 60).toString().padStart(2, '0');
      const min = (m % 60).toString().padStart(2, '0');
      allSlots.push(`${h}:${min}`);
    }

    // Find bookings for the day in UTC range (entire day in clinic timezone)
    const dayStartUtc = new Date(`${date}T00:00:00Z`);
    const dayEndUtc = new Date(`${date}T00:00:00Z`);
    dayEndUtc.setDate(dayEndUtc.getDate() + 1);

    const bookedAppointments = await Appointment.find({
      center: center._id,
      dateTime: { $gte: dayStartUtc, $lt: dayEndUtc },
      status: { $ne: 'CANCELLED' }
    });

    // Extract time in clinic's timezone for comparison
    const bookedTimes = bookedAppointments.map(a => {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      }).format(new Date(a.dateTime));
    });

    const availableSlots = allSlots.filter(s => !bookedTimes.includes(s));
    res.json({ slots: availableSlots, slotDurationMins: effectiveSlotDuration });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/public/appointments  — centerId in body OR via custom domain
router.post('/appointments', bookingLimiter, [
  body('patientName').notEmpty().withMessage('Name is required'),
  body('patientEmail').isEmail().withMessage('Valid email is required'),
  body('patientPhone').notEmpty().withMessage('Phone is required'),
  body('date').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('Valid date is required (YYYY-MM-DD)'),
  body('slotTime').matches(/^\d{2}:\d{2}$/).withMessage('Valid slot time is required (HH:MM)'),
  body('recurrence').optional().isIn(['none', 'weekly', 'biweekly', 'monthly']),
], async (req, res) => {
  const err = handleValidation(req, res);
  if (err) return;

  try {
    const center = await resolveCenter(req);
    if (!center) return res.status(400).json({ message: 'Center not found' });

    const { patientName, patientEmail, patientPhone, date, slotTime, notes, serviceTypeId, recurrence = 'none', consentGiven, paymentMethod, upiReference } = req.body;
    if (!consentGiven) return res.status(400).json({ message: 'Consent to the Privacy Policy is required to book.' });
    const timezone = center.timezone || 'UTC';

    // Direct-UPI payment (fee-free): patient pays to the clinic's UPI ID and submits the
    // transaction reference (UTR). Booking is created PENDING verification by the clinic.
    let payment = {};
    if (paymentMethod === 'UPI') {
      if (!center.upiId) return res.status(400).json({ message: 'This clinic has not enabled UPI payments.' });
      const utr = (upiReference || '').trim();
      if (!utr) return res.status(400).json({ message: 'Please enter the UPI transaction reference (UTR) after paying.' });
      if (!/^\d{12}$/.test(utr)) return res.status(400).json({ message: 'Enter a valid 12-digit UPI reference (UTR) number.' });
      let svc = null;
      if (serviceTypeId && /^[0-9a-fA-F]{24}$/.test(serviceTypeId)) svc = await ServiceType.findOne({ _id: serviceTypeId, center: center._id }).select('price requiresPayment');
      payment = {
        paymentStatus: 'PENDING', paymentMethod: 'UPI',
        paymentReference: utr,
        paymentAmount: (svc?.requiresPayment && svc?.price > 0) ? svc.price : undefined,
      };
    }

    // Link to a registered patient account (if any) so the patient ID shows up.
    const patientAcct = await User.findOne({ email: patientEmail.toLowerCase().trim(), role: 'PATIENT' }).select('_id patientId').lean();
    const { CONSENT_VERSION } = require('../config/compliance');
    const consentAt = new Date();

    // Build list of dates based on recurrence
    const dates = [date];
    if (recurrence === 'weekly') {
      for (let i = 1; i <= 3; i++) {
        const d = new Date(date + 'T12:00:00Z');
        d.setUTCDate(d.getUTCDate() + i * 7);
        dates.push(d.toISOString().slice(0, 10));
      }
    } else if (recurrence === 'biweekly') {
      for (let i = 1; i <= 3; i++) {
        const d = new Date(date + 'T12:00:00Z');
        d.setUTCDate(d.getUTCDate() + i * 14);
        dates.push(d.toISOString().slice(0, 10));
      }
    } else if (recurrence === 'monthly') {
      for (let i = 1; i <= 2; i++) {
        const d = new Date(date + 'T12:00:00Z');
        d.setUTCMonth(d.getUTCMonth() + i);
        dates.push(d.toISOString().slice(0, 10));
      }
    }

    // Validate no conflicts for any of the dates
    const dateTimes = dates.map(d => clinicLocalToUtc(d, slotTime, timezone));
    for (let i = 0; i < dateTimes.length; i++) {
      const conflict = await Appointment.findOne({ center: center._id, dateTime: dateTimes[i], status: { $ne: 'CANCELLED' } });
      if (conflict) return res.status(409).json({ message: `Time slot on ${dates[i]} is already booked. Please choose another.` });
      const blocked = await BlockedDate.findOne({ center: center._id, date: dates[i] });
      if (blocked) return res.status(409).json({ message: `${dates[i]} is a blocked date${blocked.reason ? ': ' + blocked.reason : ''}.` });
    }

    const recurringGroupId = recurrence !== 'none' ? new (require('mongoose').Types.ObjectId)().toString() : undefined;

    const appointments = await Appointment.insertMany(
      dateTimes.map(dt => ({
        center: center._id, patientName, patientEmail, patientPhone,
        dateTime: dt, notes, serviceType: serviceTypeId || undefined,
        patientUser: patientAcct?._id, patientId: patientAcct?.patientId,
        recurringGroupId,
        consentGiven: true, consentVersion: CONSENT_VERSION, consentAt,
        ...payment,
      }))
    );

    require('../services/complianceLog').log({
      action: 'CONSENT_GIVEN', actorEmail: patientEmail, targetType: 'Appointment', targetId: appointments[0]._id,
      ip: require('../services/complianceLog').clientIp(req), detail: `Booking consent v${CONSENT_VERSION}`
    });

    sendAppointmentConfirmation({
      to: patientEmail, patientName, clinicName: center.name, dateTime: dateTimes[0],
      recurring: dates.length > 1 ? dates : undefined
    }).catch(e => console.error('Email error:', e));

    fireWebhooks(center._id, 'appointment.created', {
      appointmentId: appointments[0]._id,
      patientName, patientEmail, dateTime: dateTimes[0], status: 'PENDING'
    }).catch(() => {});

    require('../services/realtime').notifyAppointmentChange(center._id, patientEmail, { type: 'created' });

    res.status(201).json(appointments[0]);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: 'One of the selected time slots is already booked.' });
    }
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
