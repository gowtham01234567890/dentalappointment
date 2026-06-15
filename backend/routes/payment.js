const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const Center = require('../models/Center');
const Appointment = require('../models/Appointment');
const ServiceType = require('../models/ServiceType');
const User = require('../models/User');
const { sendAppointmentConfirmation, sendPaymentReceipt } = require('../services/emailService');
const { fireWebhooks } = require('../services/webhookService');
const { bookingLimiter } = require('../middleware/rateLimitMiddleware');

const getRazorpay = () => {
  if (!process.env.RAZORPAY_KEY_ID) throw new Error('Razorpay not configured');
  const Razorpay = require('razorpay');
  return new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
};

// Convert "YYYY-MM-DD" + "HH:MM" in a given IANA timezone to a UTC Date.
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

// POST /api/payment/create-order
// Creates a Razorpay order for an appointment slot
// Body: { centerId, date, slotTime, amount } (amount in paise)
// Returns: { orderId, keyId, amount }
router.post('/create-order', bookingLimiter, async (req, res) => {
  try {
    const { centerId, date, slotTime, amount } = req.body;
    if (!centerId || !date || !slotTime || !amount) {
      return res.status(400).json({ message: 'centerId, date, slotTime, and amount are required' });
    }

    let center;
    if (centerId.match(/^[0-9a-fA-F]{24}$/)) {
      center = await Center.findById(centerId);
    }
    if (!center) center = await Center.findOne({ slug: centerId });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const razorpay = getRazorpay();
    const order = await razorpay.orders.create({
      amount: Math.round(amount), // in paise
      currency: 'INR',
      receipt: `appt_${Date.now()}`,
      notes: { centerId: center._id.toString(), date, slotTime }
    });

    res.json({ orderId: order.id, keyId: process.env.RAZORPAY_KEY_ID, amount: order.amount });
  } catch (err) {
    console.error('Payment create-order error:', err);
    res.status(500).json({ message: err.message });
  }
});

// POST /api/payment/verify
// Verifies payment signature and creates the appointment
// Body: { razorpay_order_id, razorpay_payment_id, razorpay_signature, appointmentData }
// On success: creates the appointment with paymentStatus: 'PAID'
router.post('/verify', bookingLimiter, async (req, res) => {
  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      appointmentData
    } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !appointmentData) {
      return res.status(400).json({ message: 'Missing payment verification fields' });
    }

    if (!process.env.RAZORPAY_KEY_SECRET) {
      return res.status(500).json({ message: 'Razorpay not configured' });
    }

    // Verify signature
    const generated = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (generated !== razorpay_signature) {
      return res.status(400).json({ message: 'Payment signature verification failed' });
    }

    // Resolve center
    const { centerId, date, slotTime, patientName, patientEmail, patientPhone, notes, serviceTypeId, consentGiven } = appointmentData;
    if (!consentGiven) return res.status(400).json({ message: 'Consent to the Privacy Policy is required to book.' });
    let center;
    if (centerId && centerId.match(/^[0-9a-fA-F]{24}$/)) {
      center = await Center.findById(centerId);
    }
    if (!center) center = await Center.findOne({ slug: centerId });
    if (!center) return res.status(400).json({ message: 'Center not found' });

    const timezone = center.timezone || 'UTC';
    const dateTime = clinicLocalToUtc(date, slotTime, timezone);

    // Check for slot conflict
    const existingAppointment = await Appointment.findOne({
      center: center._id,
      dateTime,
      status: { $ne: 'CANCELLED' }
    });
    if (existingAppointment) {
      return res.status(409).json({ message: 'This time slot is already booked. Please contact the clinic for a refund.' });
    }

    // Look up the service (for name + amount on the receipt)
    let service = null;
    if (serviceTypeId && serviceTypeId.match(/^[0-9a-fA-F]{24}$/)) {
      service = await ServiceType.findById(serviceTypeId).select('name price');
    }
    const paidAmount = service?.price ?? (req.body.amount ? req.body.amount / 100 : undefined);

    const { CONSENT_VERSION } = require('../config/compliance');
    const patientAcct = await User.findOne({ email: patientEmail.toLowerCase().trim(), role: 'PATIENT' }).select('_id patientId').lean();

    // Create appointment with PAID status
    const appointment = await Appointment.create({
      center: center._id,
      patientName,
      patientEmail,
      patientPhone,
      dateTime,
      notes,
      serviceType: serviceTypeId || undefined,
      patientUser: patientAcct?._id, patientId: patientAcct?.patientId,
      consentGiven: true, consentVersion: CONSENT_VERSION, consentAt: new Date(),
      paymentStatus: 'PAID',
      paymentMethod: 'ONLINE',
      paymentId: razorpay_payment_id,
      paymentOrderId: razorpay_order_id,
      paymentAmount: paidAmount
    });

    sendAppointmentConfirmation({
      to: patientEmail, patientName, clinicName: center.name, dateTime
    }).catch(e => console.error('Email error:', e));

    // Payment receipt with Razorpay payment & order IDs
    sendPaymentReceipt({
      to: patientEmail,
      patientName,
      clinicName: center.name,
      serviceName: service?.name,
      amount: paidAmount,
      paymentId: razorpay_payment_id,
      orderId: razorpay_order_id,
      dateTime,
    }).catch(e => console.error('Receipt email error:', e));

    fireWebhooks(center._id, 'appointment.created', {
      appointmentId: appointment._id,
      patientName, patientEmail, dateTime, status: 'PENDING'
    }).catch(() => {});

    require('../services/realtime').notifyAppointmentChange(center._id, patientEmail, { type: 'created', paid: true });

    res.status(201).json(appointment);
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'This time slot is already booked.' });
    }
    console.error('Payment verify error:', err);
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
