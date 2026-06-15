const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');
const crypto = require('crypto');
const User = require('../models/User');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { sendOtp } = require('../services/emailService');
const { authLimiter } = require('../middleware/rateLimitMiddleware');
const RefreshToken = require('../models/RefreshToken');

const generateAccessToken = (id) => jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '15m' });

const generateRefreshToken = async (userId) => {
  const token = crypto.randomBytes(40).toString('hex');
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await RefreshToken.create({ user: userId, token, expiresAt });
  return token;
};

const handleValidation = (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  return null;
};

// POST /api/auth/register
router.post('/register', authLimiter, [
  body('name').notEmpty().withMessage('Name is required'),
  body('email').isEmail().withMessage('Valid email required'),
  body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
], async (req, res) => {
  if (handleValidation(req, res)) return;
  const { name, password, consentGiven } = req.body;
  if (!consentGiven) return res.status(400).json({ message: 'You must accept the Privacy Policy to register.' });
  const email = req.body.email.toLowerCase().trim();
  try {
    if (await User.findOne({ email })) {
      return res.status(400).json({ message: 'User already exists' });
    }
    const { CONSENT_VERSION } = require('../config/compliance');
    const { generateUniquePatientId } = require('../utils/patientId');
    const hashedPassword = await bcrypt.hash(password, 10);
    const patientId = await generateUniquePatientId();
    const user = await User.create({ name, email, password: hashedPassword, patientId, consentVersion: CONSENT_VERSION, consentAt: new Date() });
    const otp = user.createEmailVerifyOtp();
    await user.save({ validateBeforeSave: false });
    require('../services/complianceLog').log({ action: 'CONSENT_GIVEN', actorEmail: email, targetType: 'User', targetId: user._id, ip: require('../services/complianceLog').clientIp(req), detail: `Registration consent v${CONSENT_VERSION}` });
    sendOtp({ to: email, otp, type: 'verify', name }).catch(e => console.error('OTP email error:', e));
    res.status(201).json({ message: 'OTP sent to your email.', email });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/auth/register-admin
router.post('/register-admin', authLimiter, [
  body('name').notEmpty().withMessage('Name is required'),
  body('email').isEmail().withMessage('Valid email required'),
  body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
], async (req, res) => {
  if (handleValidation(req, res)) return;
  const { name, password } = req.body;
  const email = req.body.email.toLowerCase().trim();
  try {
    if (await User.findOne({ email })) {
      return res.status(400).json({ message: 'User already exists' });
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await User.create({ name, email, password: hashedPassword, role: 'ADMIN' });
    const otp = user.createEmailVerifyOtp();
    await user.save({ validateBeforeSave: false });
    sendOtp({ to: email, otp, type: 'verify', name }).catch(e => console.error('OTP email error:', e));
    res.status(201).json({ message: 'OTP sent to your email.', email });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/auth/verify-otp — verify email with OTP, returns tokens
router.post('/verify-otp', authLimiter, [
  body('email').isEmail().withMessage('Valid email required'),
  body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits'),
], async (req, res) => {
  if (handleValidation(req, res)) return;
  const email = req.body.email.toLowerCase().trim();
  const { otp } = req.body;
  try {
    const user = await User.findOne({
      email,
      emailVerifyOtp: otp,
      emailVerifyExpires: { $gt: Date.now() }
    });
    if (!user) return res.status(400).json({ message: 'Invalid or expired OTP.' });
    user.emailVerified = true;
    user.emailVerifyOtp = undefined;
    user.emailVerifyExpires = undefined;
    await user.save();
    await require('../utils/patientId').ensurePatientId(user);
    const accessToken = generateAccessToken(user._id);
    const refreshToken = await generateRefreshToken(user._id);
    res.json({
      _id: user._id, name: user.name, email: user.email, role: user.role,
      patientId: user.patientId, emailVerified: true, token: accessToken, refreshToken
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/auth/resend-otp — resend verification OTP
router.post('/resend-otp', authLimiter, [
  body('email').isEmail().withMessage('Valid email required'),
], async (req, res) => {
  if (handleValidation(req, res)) return;
  try {
    const user = await User.findOne({ email: req.body.email, emailVerified: false });
    if (!user) return res.json({ message: 'OTP sent if account exists and is unverified.' });
    const otp = user.createEmailVerifyOtp();
    await user.save({ validateBeforeSave: false });
    sendOtp({ to: user.email, otp, type: 'verify', name: user.name }).catch(e => console.error('OTP email error:', e));
    res.json({ message: 'New OTP sent to your email.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/auth/login
router.post('/login', authLimiter, [
  body('email').isEmail().withMessage('Valid email required'),
  body('password').notEmpty().withMessage('Password is required'),
], async (req, res) => {
  if (handleValidation(req, res)) return;
  const email = req.body.email.toLowerCase().trim();
  const { password } = req.body;
  try {
    const user = await User.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.password))) {
      const { log, clientIp } = require('../services/complianceLog');
      log({ action: 'LOGIN_FAILED', actorEmail: email, ip: clientIp(req), detail: 'Invalid credentials' });
      return res.status(401).json({ message: 'Invalid email or password' });
    }
    if (!user.emailVerified) {
      // Re-send OTP so they can complete verification
      const otp = user.createEmailVerifyOtp();
      await user.save({ validateBeforeSave: false });
      sendOtp({ to: user.email, otp, type: 'verify', name: user.name }).catch(() => {});
      return res.status(403).json({
        message: 'Please verify your email. A new OTP has been sent.',
        requiresVerification: true,
        email: user.email
      });
    }
    await require('../utils/patientId').ensurePatientId(user);
    const accessToken = generateAccessToken(user._id);
    const refreshToken = await generateRefreshToken(user._id);
    res.json({
      _id: user._id, name: user.name, email: user.email, role: user.role,
      center: user.center, patientId: user.patientId, token: accessToken, refreshToken
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/auth/forgot-password — send OTP
router.post('/forgot-password', authLimiter, [
  body('email').isEmail().withMessage('Valid email required'),
], async (req, res) => {
  if (handleValidation(req, res)) return;
  try {
    const user = await User.findOne({ email: req.body.email.toLowerCase().trim() });
    if (!user) return res.json({ message: 'If that email is registered, an OTP has been sent.' });
    const otp = user.createPasswordResetOtp();
    await user.save({ validateBeforeSave: false });
    sendOtp({ to: user.email, otp, type: 'reset', name: user.name }).catch(e => console.error('OTP email error:', e));
    res.json({ message: 'If that email is registered, an OTP has been sent.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/auth/reset-password — verify OTP and set new password
router.post('/reset-password', authLimiter, [
  body('email').isEmail().withMessage('Valid email required'),
  body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits'),
  body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
], async (req, res) => {
  if (handleValidation(req, res)) return;
  const email = req.body.email.toLowerCase().trim();
  const { otp, password } = req.body;
  try {
    const user = await User.findOne({
      email,
      passwordResetOtp: otp,
      passwordResetExpires: { $gt: Date.now() }
    });
    if (!user) return res.status(400).json({ message: 'Invalid or expired OTP.' });
    user.password = await bcrypt.hash(password, 10);
    user.passwordResetOtp = undefined;
    user.passwordResetExpires = undefined;
    await user.save();
    res.json({ message: 'Password reset successful. You can now log in.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/auth/refresh
router.post('/refresh', authLimiter, async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken) return res.status(401).json({ message: 'Refresh token required' });
  try {
    const stored = await RefreshToken.findOneAndDelete({
      token: refreshToken,
      expiresAt: { $gt: new Date() }
    });
    if (!stored) return res.status(401).json({ message: 'Invalid or expired refresh token' });
    const accessToken = generateAccessToken(stored.user);
    const newRefreshToken = await generateRefreshToken(stored.user);
    res.json({ token: accessToken, refreshToken: newRefreshToken });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/auth/logout
router.post('/logout', authLimiter, async (req, res) => {
  const { refreshToken } = req.body;
  try {
    if (refreshToken) await RefreshToken.deleteOne({ token: refreshToken });
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
