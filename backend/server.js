const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const dotenv = require('dotenv');
const { runReminderJob } = require('./services/reminderService');
const { startRetentionJob } = require('./services/retentionService');

dotenv.config();

const app = express();

app.set('trust proxy', 1);

app.use(cors());
app.use(express.json());
app.use('/uploads', require('express').static('uploads'));

// Routes
const authRoutes = require('./routes/auth');
const publicRoutes = require('./routes/public');
const adminRoutes = require('./routes/admin');
const staffRoutes = require('./routes/staff');
const patientRoutes = require('./routes/patient');
const superAdminRoutes = require('./routes/superadmin');
const paymentRoutes = require('./routes/payment');

app.use('/api/auth', authRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/patient', patientRoutes);
app.use('/api/superadmin', superAdminRoutes);
app.use('/api/payment', paymentRoutes);

app.get('/', (req, res) => {
  res.send('ToothSync API');
});

// Start the server + DB + realtime only when run directly (not when imported by tests)
if (require.main === module) {
  mongoose.connect(process.env.MONGO_URI)
    .then(() => {
      console.log('MongoDB connected');
      runReminderJob();
      startRetentionJob();
    })
    .catch(err => console.error('MongoDB connection error:', err));

  const http = require('http');
  const realtime = require('./services/realtime');
  const server = http.createServer(app);
  realtime.init(server);

  const PORT = process.env.PORT || 5000;
  server.listen(PORT, () => console.log(`Server running on port ${PORT} (with realtime)`));
}

module.exports = app;
