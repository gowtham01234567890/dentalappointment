// Lightweight Socket.IO wrapper for pushing live appointment updates.
let io = null;

const init = (server) => {
  const { Server } = require('socket.io');
  io = new Server(server, { cors: { origin: '*', methods: ['GET', 'POST'] } });
  io.on('connection', (socket) => {
    // Clients join rooms: `center:<id>` (admin/staff) and `patient:<email>` (patient)
    socket.on('join', (room) => { if (typeof room === 'string') socket.join(room); });
    socket.on('leave', (room) => { if (typeof room === 'string') socket.leave(room); });
  });
  return io;
};

// Notify everyone watching a clinic (admins, staff) + the affected patient.
const notifyAppointmentChange = (centerId, patientEmail, payload = {}) => {
  if (!io) return;
  const data = { at: Date.now(), ...payload };
  if (centerId) io.to(`center:${centerId}`).emit('appt:update', data);
  if (patientEmail) io.to(`patient:${String(patientEmail).toLowerCase()}`).emit('appt:update', data);
};

module.exports = { init, notifyAppointmentChange, getIo: () => io };
