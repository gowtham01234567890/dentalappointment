const mongoose = require('mongoose');

const generateOtp = () => Math.floor(100000 + Math.random() * 900000).toString();

const UserSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true },
  role: {
    type: String,
    enum: ['SUPER_ADMIN', 'ADMIN', 'STAFF', 'PATIENT'],
    default: 'PATIENT'
  },
  center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center' },
  patientId: { type: String, unique: true, sparse: true, index: true }, // readable global ID for patients (PT-XXXXXX)
  emailVerified: { type: Boolean, default: false },
  consentVersion: { type: String },
  consentAt: { type: Date },
  emailVerifyOtp: { type: String },
  emailVerifyExpires: { type: Date },
  passwordResetOtp: { type: String },
  passwordResetExpires: { type: Date }
}, { timestamps: true });

UserSchema.methods.createEmailVerifyOtp = function () {
  const otp = generateOtp();
  this.emailVerifyOtp = otp;
  this.emailVerifyExpires = Date.now() + 10 * 60 * 1000; // 10 minutes
  return otp;
};

UserSchema.methods.createPasswordResetOtp = function () {
  const otp = generateOtp();
  this.passwordResetOtp = otp;
  this.passwordResetExpires = Date.now() + 10 * 60 * 1000; // 10 minutes
  return otp;
};

module.exports = mongoose.model('User', UserSchema);
