const mongoose = require('mongoose');

// Records data-protection-relevant events (consent, data access/export/erasure,
// auth failures) for breach investigation and DPDP/GDPR accountability.
const ComplianceLogSchema = new mongoose.Schema({
  action: {
    type: String,
    enum: ['CONSENT_GIVEN', 'DATA_EXPORT', 'DATA_ERASURE', 'LOGIN_FAILED', 'DATA_ACCESS'],
    required: true,
  },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // null for public actions
  actorEmail: { type: String },
  targetType: { type: String },   // e.g. 'Appointment', 'User'
  targetId: { type: String },
  ip: { type: String },
  detail: { type: String },
}, { timestamps: true });

ComplianceLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model('ComplianceLog', ComplianceLogSchema);
