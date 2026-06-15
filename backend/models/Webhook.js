const mongoose = require('mongoose');

const WebhookSchema = new mongoose.Schema({
  center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true },
  url: { type: String, required: true },
  events: [{ type: String, enum: ['appointment.created', 'appointment.confirmed', 'appointment.cancelled', 'appointment.rescheduled'] }],
  secret: { type: String },
  isActive: { type: Boolean, default: true },
  lastTriggeredAt: { type: Date },
  lastStatus: { type: Number }
}, { timestamps: true });

module.exports = mongoose.model('Webhook', WebhookSchema);
