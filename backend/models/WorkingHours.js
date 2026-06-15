const mongoose = require('mongoose');

const WorkingHoursSchema = new mongoose.Schema({
  center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true, unique: true },
  // Each day: { enabled: bool, start: "09:00", end: "17:00", slotDurationMins: 30 }
  monday:    { enabled: { type: Boolean, default: true }, start: { type: String, default: '09:00' }, end: { type: String, default: '17:00' } },
  tuesday:   { enabled: { type: Boolean, default: true }, start: { type: String, default: '09:00' }, end: { type: String, default: '17:00' } },
  wednesday: { enabled: { type: Boolean, default: true }, start: { type: String, default: '09:00' }, end: { type: String, default: '17:00' } },
  thursday:  { enabled: { type: Boolean, default: true }, start: { type: String, default: '09:00' }, end: { type: String, default: '17:00' } },
  friday:    { enabled: { type: Boolean, default: true }, start: { type: String, default: '09:00' }, end: { type: String, default: '17:00' } },
  saturday:  { enabled: { type: Boolean, default: false }, start: { type: String, default: '09:00' }, end: { type: String, default: '13:00' } },
  sunday:    { enabled: { type: Boolean, default: false }, start: { type: String, default: '09:00' }, end: { type: String, default: '13:00' } },
  slotDurationMins: { type: Number, default: 30 }
}, { timestamps: true });

module.exports = mongoose.model('WorkingHours', WorkingHoursSchema);
