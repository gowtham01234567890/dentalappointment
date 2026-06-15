const mongoose = require('mongoose');

const BlockedDateSchema = new mongoose.Schema({
  center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true },
  date: { type: String, required: true }, // YYYY-MM-DD
  reason: { type: String, default: '' }
}, { timestamps: true });

BlockedDateSchema.index({ center: 1, date: 1 }, { unique: true });

module.exports = mongoose.model('BlockedDate', BlockedDateSchema);
