const jwt = require('jsonwebtoken');
const User = require('../models/User');

const protect = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Not authorized, no token' });
  }
  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = await User.findById(decoded.id).select('-password');
    if (!req.user) return res.status(401).json({ message: 'User not found' });
    if (!req.user.emailVerified) {
      return res.status(403).json({ message: 'Please verify your email address before continuing.' });
    }
    next();
  } catch (error) {
    return res.status(401).json({ message: 'Not authorized, token failed' });
  }
};

const admin = (req, res, next) => {
  if (req.user && (req.user.role === 'ADMIN' || req.user.role === 'SUPER_ADMIN')) {
    return next();
  }
  return res.status(403).json({ message: 'Not authorized as an admin' });
};

const superAdmin = (req, res, next) => {
  if (req.user && req.user.role === 'SUPER_ADMIN') {
    return next();
  }
  return res.status(403).json({ message: 'Not authorized as a super admin' });
};

const staff = (req, res, next) => {
  if (req.user && (req.user.role === 'STAFF' || req.user.role === 'ADMIN' || req.user.role === 'SUPER_ADMIN')) {
    return next();
  }
  return res.status(403).json({ message: 'Not authorized as staff' });
};

module.exports = { protect, admin, superAdmin, staff };
