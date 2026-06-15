const mongoose = require('mongoose');

const AppointmentSchema = new mongoose.Schema({
  center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true },
  patientName: { type: String, required: true },
  patientEmail: { type: String, required: true },
  patientPhone: { type: String, required: true },
  patientUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // Optional if logged in
  patientId: { type: String }, // readable patient ID copied from the patient's account (if registered)
  staff: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // Optional assigned staff
  dateTime: { type: Date, required: true },
  status: { type: String, enum: ['PENDING', 'CONFIRMED', 'CANCELLED'], default: 'PENDING' },
  cancellationReason: { type: String },
  cancelledBy: { type: String, enum: ['PATIENT', 'STAFF', 'ADMIN'] },
  cancelledByName: { type: String },
  cancelledAt: { type: Date },
  rescheduledBy: { type: String, enum: ['PATIENT', 'STAFF', 'ADMIN'] },
  rescheduledByName: { type: String },
  rescheduledAt: { type: Date },
  rescheduleReason: { type: String },
  notes: { type: String },
  serviceType: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceType' },
  adminNotes: { type: String },
  reminderSent: { type: Boolean, default: false },
  smsReminderSent: { type: Boolean, default: false },
  consentGiven: { type: Boolean, default: false },
  consentVersion: { type: String },
  consentAt: { type: Date },
  paymentStatus: { type: String, enum: ['NOT_REQUIRED', 'PENDING', 'PAID'], default: 'NOT_REQUIRED' },
  paymentMethod: { type: String, enum: ['ONLINE', 'CASH', 'UPI'] },
  paymentId: { type: String },
  paymentOrderId: { type: String },
  paymentAmount: { type: Number },
  paymentReference: { type: String }, // UPI transaction ref / UTR entered by the patient for direct-UPI payments
  paymentRejected: { type: Boolean, default: false }, // clinic couldn't verify the UPI ref; patient should re-submit
  paymentVerifiedBy: { type: String }, // staff/admin name who confirmed a direct-UPI payment
  paymentVerifiedByRole: { type: String, enum: ['ADMIN', 'STAFF'] }, // role of the confirmer
  paymentVerifiedAt: { type: Date },
  recurringGroupId: { type: String } // shared ID across recurring appointments
}, { timestamps: true });

AppointmentSchema.index(
  { center: 1, dateTime: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['PENDING', 'CONFIRMED'] } }
  }
);

module.exports = mongoose.model('Appointment', AppointmentSchema);
