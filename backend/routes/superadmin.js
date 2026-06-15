const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Center = require('../models/Center');
const Appointment = require('../models/Appointment');
const { protect, superAdmin } = require('../middleware/authMiddleware');

router.use(protect);
router.use(superAdmin);

// GET /api/superadmin/stats — platform-wide stats
router.get('/stats', async (req, res) => {
  try {
    const [totalCenters, totalUsers, totalAppointments, adminCount] = await Promise.all([
      Center.countDocuments(),
      User.countDocuments(),
      Appointment.countDocuments(),
      User.countDocuments({ role: 'ADMIN' }),
    ]);
    res.json({ totalCenters, totalUsers, totalAppointments, adminCount });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/superadmin/centers — all clinics with pagination
router.get('/centers', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;

    const [centers, total] = await Promise.all([
      Center.find().populate('admin', 'name email').sort({ createdAt: -1 }).skip(skip).limit(limit),
      Center.countDocuments()
    ]);
    res.json({ centers, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/superadmin/users — all users with pagination + role filter
router.get('/users', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;
    const role = req.query.role;
    const query = role ? { role } : {};

    const [users, total] = await Promise.all([
      User.find(query).select('-password').populate('center', 'name').sort({ createdAt: -1 }).skip(skip).limit(limit),
      User.countDocuments(query)
    ]);
    res.json({ users, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// PATCH /api/superadmin/users/:id/role — change user role
router.patch('/users/:id/role', async (req, res) => {
  const { role } = req.body;
  if (!['SUPER_ADMIN', 'ADMIN', 'STAFF', 'PATIENT'].includes(role)) {
    return res.status(400).json({ message: 'Invalid role' });
  }
  try {
    const user = await User.findByIdAndUpdate(req.params.id, { role }, { new: true }).select('-password');
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// DELETE /api/superadmin/centers/:id — remove a clinic
router.delete('/centers/:id', async (req, res) => {
  try {
    await Center.findByIdAndDelete(req.params.id);
    res.json({ message: 'Center removed' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});


module.exports = router;
