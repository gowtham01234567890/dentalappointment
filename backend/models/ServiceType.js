const mongoose = require('mongoose');

const ServiceTypeSchema = new mongoose.Schema({
  center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true },
  name: { type: String, required: true },
  durationMins: { type: Number, required: true, min: 5, max: 480, default: 30 },
  color: { type: String, default: '#2563eb' },
  price: { type: Number, default: 0 },
  requiresPayment: { type: Boolean, default: false },
  isActive: { type: Boolean, default: true }
}, { timestamps: true });

module.exports = mongoose.model('ServiceType', ServiceTypeSchema);
