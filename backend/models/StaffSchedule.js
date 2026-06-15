const mongoose = require('mongoose');

const StaffScheduleSchema = new mongoose.Schema({
  staff: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true },
  monday:    { enabled: Boolean, start: String, end: String },
  tuesday:   { enabled: Boolean, start: String, end: String },
  wednesday: { enabled: Boolean, start: String, end: String },
  thursday:  { enabled: Boolean, start: String, end: String },
  friday:    { enabled: Boolean, start: String, end: String },
  saturday:  { enabled: Boolean, start: String, end: String },
  sunday:    { enabled: Boolean, start: String, end: String },
  slotDurationMins: { type: Number, default: 30 }
}, { timestamps: true });

module.exports = mongoose.model('StaffSchedule', StaffScheduleSchema);
