/**
 * Multi-tenant data-isolation tests.
 * Asserts that Clinic A's users can never read or mutate Clinic B's data.
 */
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';

const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');

const app = require('../server');
const User = require('../models/User');
const Center = require('../models/Center');
const Appointment = require('../models/Appointment');
const ServiceType = require('../models/ServiceType');

let mongod;
const token = (id) => `Bearer ${jwt.sign({ id }, process.env.JWT_SECRET)}`;

// Seeded handles
const A = {}; // clinic A
const B = {}; // clinic B

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  const seedClinic = async (slug) => {
    const adminUser = await User.create({ name: `${slug} Admin`, email: `admin-${slug}@x.com`, password: 'x', role: 'ADMIN', emailVerified: true });
    const center = await Center.create({ name: `${slug} Clinic`, slug, admin: adminUser._id, timezone: 'Asia/Kolkata' });
    const staffUser = await User.create({ name: `${slug} Staff`, email: `staff-${slug}@x.com`, password: 'x', role: 'STAFF', center: center._id, emailVerified: true });
    const patientUser = await User.create({ name: `${slug} Patient`, email: `pat-${slug}@x.com`, password: 'x', role: 'PATIENT', emailVerified: true });
    const service = await ServiceType.create({ center: center._id, name: 'Cleaning', durationMins: 30, price: 0 });
    const appt = await Appointment.create({
      center: center._id, patientName: `${slug} P`, patientEmail: `pat-${slug}@x.com`, patientPhone: '123',
      patientUser: patientUser._id, dateTime: new Date(Date.now() + 86400000), status: 'PENDING',
    });
    return { adminUser, center, staffUser, patientUser, service, appt };
  };

  Object.assign(A, await seedClinic('a'));
  Object.assign(B, await seedClinic('b'));
}, 120000);

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

describe('Admin tenant isolation', () => {
  test('admin only sees their own clinic appointments', async () => {
    const res = await request(app).get('/api/admin/appointments').set('Authorization', token(A.adminUser._id));
    expect(res.status).toBe(200);
    const list = res.body.appointments || res.body;
    expect(list.every(a => a.center === String(A.center._id) || a.center?._id === String(A.center._id))).toBe(true);
    expect(list.some(a => String(a._id) === String(B.appt._id))).toBe(false);
  });

  test("admin cannot change another clinic's appointment status", async () => {
    const res = await request(app)
      .patch(`/api/admin/appointments/${B.appt._id}/status`)
      .set('Authorization', token(A.adminUser._id))
      .send({ status: 'CONFIRMED' });
    expect(res.status).toBe(404);
    const fresh = await Appointment.findById(B.appt._id);
    expect(fresh.status).toBe('PENDING'); // untouched
  });

  test("admin cannot edit another clinic's service", async () => {
    const res = await request(app)
      .patch(`/api/admin/services/${B.service._id}`)
      .set('Authorization', token(A.adminUser._id))
      .send({ name: 'Hacked' });
    expect(res.status).toBe(404);
    const fresh = await ServiceType.findById(B.service._id);
    expect(fresh.name).toBe('Cleaning'); // untouched
  });

  test("admin cannot delete another clinic's staff", async () => {
    await request(app)
      .delete(`/api/admin/staff/${B.staffUser._id}`)
      .set('Authorization', token(A.adminUser._id));
    const fresh = await User.findById(B.staffUser._id);
    expect(fresh).not.toBeNull(); // still exists
  });
});

describe('Staff tenant isolation', () => {
  test("staff cannot change another clinic's appointment", async () => {
    const res = await request(app)
      .patch(`/api/staff/appointments/${B.appt._id}/status`)
      .set('Authorization', token(A.staffUser._id))
      .send({ status: 'CONFIRMED' });
    expect(res.status).toBe(404);
  });
});

describe('Patient isolation', () => {
  test('patient only sees their own appointments', async () => {
    const res = await request(app).get('/api/patient/appointments').set('Authorization', token(A.patientUser._id));
    expect(res.status).toBe(200);
    expect(res.body.some(a => String(a._id) === String(B.appt._id))).toBe(false);
  });

  test("patient cannot cancel another patient's appointment", async () => {
    const res = await request(app)
      .patch(`/api/patient/appointments/${B.appt._id}/cancel`)
      .set('Authorization', token(A.patientUser._id))
      .send({ cancellationReason: 'nope' });
    expect(res.status).toBe(404);
    const fresh = await Appointment.findById(B.appt._id);
    expect(fresh.status).toBe('PENDING');
  });
});

describe('Appointment booking flows', () => {
  // Admin (NewApptModal), patient (BookingModal) and the public no-login page
  // all POST to /api/public/appointments — exercise it and assert tenant scoping.
  const book = (centerId, slot, email = 'walkin@x.com') =>
    request(app).post('/api/public/appointments').send({
      patientName: 'Walk In', patientEmail: email, patientPhone: '999',
      date: '2026-12-01', slotTime: slot, centerId: String(centerId), consentGiven: true,
    });

  test('without-login booking creates an appointment for the clinic', async () => {
    const res = await book(A.center._id, '10:00');
    expect(res.status).toBe(201);
    expect(String(res.body.center)).toBe(String(A.center._id));
  });

  test('admin-created booking (public endpoint) works', async () => {
    const res = await book(A.center._id, '10:30');
    expect(res.status).toBe(201);
  });

  test("patient booking shows in their portal but not another clinic's admin", async () => {
    const res = await book(A.center._id, '11:00', 'pat-a@x.com');
    expect(res.status).toBe(201);
    const portal = await request(app).get('/api/patient/appointments').set('Authorization', token(A.patientUser._id));
    expect(portal.body.some(a => a.patientEmail === 'pat-a@x.com')).toBe(true);
    const bAdmin = await request(app).get('/api/admin/appointments').set('Authorization', token(B.adminUser._id));
    const bList = bAdmin.body.appointments || bAdmin.body;
    expect(bList.some(a => a.patientEmail === 'pat-a@x.com')).toBe(false);
  });

  test('booking for clinic A is visible to clinic A staff, not clinic B staff', async () => {
    const res = await book(A.center._id, '11:30', 'staff-test@x.com');
    expect(res.status).toBe(201);
    const aStaff = await request(app).get('/api/staff/appointments').set('Authorization', token(A.staffUser._id));
    const aList = aStaff.body.appointments || aStaff.body;
    expect(aList.some(a => a.patientEmail === 'staff-test@x.com')).toBe(true);
    const bStaff = await request(app).get('/api/staff/appointments').set('Authorization', token(B.staffUser._id));
    const bList = bStaff.body.appointments || bStaff.body;
    expect(bList.some(a => a.patientEmail === 'staff-test@x.com')).toBe(false);
  });

  test('double-booking the same slot is rejected', async () => {
    const first = await book(A.center._id, '12:00');
    expect(first.status).toBe(201);
    const dup = await book(A.center._id, '12:00');
    expect(dup.status).toBe(409);
  });

  test('booking without consent is rejected', async () => {
    const res = await request(app).post('/api/public/appointments').send({
      patientName: 'No Consent', patientEmail: 'nc@x.com', patientPhone: '999',
      date: '2026-12-02', slotTime: '10:00', centerId: String(A.center._id),
    });
    expect(res.status).toBe(400);
  });
});

describe('Auth guards', () => {
  test('patient cannot access admin routes', async () => {
    const res = await request(app).get('/api/admin/appointments').set('Authorization', token(A.patientUser._id));
    expect(res.status).toBe(403);
  });

  test('public center endpoint does not leak the admin reference', async () => {
    const res = await request(app).get(`/api/public/center?centerId=${A.center._id}`);
    expect(res.status).toBe(200);
    expect(res.body.admin).toBeUndefined();
  });
});
