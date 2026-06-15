const Appointment = require('../models/Appointment');
const ServiceType = require('../models/ServiceType');
const BlockedDate = require('../models/BlockedDate');
const { clinicLocalToUtc } = require('../utils/datetime');
const { CONSENT_VERSION } = require('../config/compliance');
const { sendAppointmentConfirmation } = require('./emailService');
const realtime = require('./realtime');

// Authenticated booking handler shared by admin + staff routes.
// `getCenter(req)` resolves the caller's clinic. Supports an optional
// `cashPaid` flag so front-desk staff can mark a paid service as settled in cash.
const createApptHandler = (getCenter) => async (req, res) => {
  try {
    const center = await getCenter(req);
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const { patientName, patientEmail, patientPhone, notes, date, slotTime, serviceTypeId, consentGiven, cashPaid } = req.body;
    if (!patientName || !patientEmail || !patientPhone || !date || !slotTime) {
      return res.status(400).json({ message: 'Patient name, email, phone, date and slot are required.' });
    }
    if (!consentGiven) return res.status(400).json({ message: 'Please confirm the patient has consented.' });

    const timezone = center.timezone || 'UTC';
    const dateTime = clinicLocalToUtc(date, slotTime, timezone);

    const conflict = await Appointment.findOne({ center: center._id, dateTime, status: { $ne: 'CANCELLED' } });
    if (conflict) return res.status(409).json({ message: 'That slot is already booked.' });
    const blockedDay = await BlockedDate.findOne({ center: center._id, date });
    if (blockedDay) return res.status(409).json({ message: `${date} is blocked${blockedDay.reason ? ': ' + blockedDay.reason : ''}.` });

    let service = null;
    if (serviceTypeId && /^[0-9a-fA-F]{24}$/.test(serviceTypeId)) {
      service = await ServiceType.findOne({ _id: serviceTypeId, center: center._id });
    }
    const needsPay = !!(service?.requiresPayment && service?.price > 0);
    let paymentStatus = 'NOT_REQUIRED', paymentMethod, paymentAmount;
    if (needsPay) {
      if (cashPaid) { paymentStatus = 'PAID'; paymentMethod = 'CASH'; paymentAmount = service.price; }
      else { paymentStatus = 'PENDING'; } // online payment not collected on this path
    }

    // Link to a registered patient account (if any) so the patient ID shows up.
    const patientAcct = await require('../models/User').findOne({ email: patientEmail.toLowerCase().trim(), role: 'PATIENT' }).select('_id patientId').lean();

    const appointment = await Appointment.create({
      center: center._id, patientName, patientEmail, patientPhone, dateTime, notes,
      serviceType: serviceTypeId || undefined,
      patientUser: patientAcct?._id, patientId: patientAcct?.patientId,
      consentGiven: true, consentVersion: CONSENT_VERSION, consentAt: new Date(),
      paymentStatus, paymentMethod, paymentAmount,
    });

    sendAppointmentConfirmation({ to: patientEmail, patientName, clinicName: center.name, dateTime }).catch(() => {});
    realtime.notifyAppointmentChange(center._id, patientEmail, { type: 'created' });

    res.status(201).json(appointment);
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'That slot is already booked.' });
    res.status(500).json({ message: err.message });
  }
};

module.exports = { createApptHandler };
