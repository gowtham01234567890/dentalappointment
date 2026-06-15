const { Resend } = require('resend');

let _resend = null;
const getResend = () => {
  if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY);
  return _resend;
};

const from = (name) => `"${name}" <noreply@${process.env.EMAIL_DOMAIN || 'localhost'}>`;

const sendOtp = async ({ to, otp, type = 'verify', name = '' }) => {
  const isReset = type === 'reset';
  await getResend().emails.send({
    from: from('ToothSync'),
    to: [to],
    subject: isReset ? 'Your password reset code' : 'Verify your email — ToothSync',
    html: `
      <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#f8fafc;border-radius:12px;">
        <div style="text-align:center;margin-bottom:24px;">
          <span style="font-size:2rem;">🦷</span>
          <h2 style="color:#2563eb;margin:8px 0 4px;">ToothSync</h2>
        </div>
        <h3 style="color:#1e293b;margin-bottom:8px;">
          ${isReset ? 'Reset your password' : 'Verify your email'}
        </h3>
        <p style="color:#475569;margin-bottom:24px;">
          ${isReset
            ? `Hi${name ? ' ' + name : ''},<br>Use the code below to reset your password.`
            : `Hi${name ? ' ' + name : ''},<br>Enter this code to verify your email address.`
          }
        </p>
        <div style="background:#fff;border:2px solid #2563eb;border-radius:12px;padding:24px;text-align:center;margin-bottom:24px;">
          <span style="font-size:2.5rem;font-weight:700;letter-spacing:0.25em;color:#2563eb;">${otp}</span>
        </div>
        <p style="color:#94a3b8;font-size:0.85rem;text-align:center;">
          This code expires in <strong>10 minutes</strong>.<br>
          If you didn't request this, you can safely ignore this email.
        </p>
      </div>
    `
  });
};

const sendAppointmentConfirmation = async ({ to, patientName, clinicName, dateTime, fromName, recurring }) => {
  const formattedDate = new Date(dateTime).toLocaleString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  const recurringBlock = recurring && recurring.length > 1
    ? `<div style="background:#fff;border-left:4px solid #f59e0b;padding:15px;border-radius:8px;margin:20px 0;">
        <p style="margin:0 0 8px;font-weight:700;">📋 All Scheduled Dates:</p>
        ${recurring.map((d, i) => `<p style="margin:4px 0;">${i + 1}. ${new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>`).join('')}
      </div>`
    : '';
  await getResend().emails.send({
    from: from(fromName || clinicName),
    to: [to],
    subject: `Booking Received — ${clinicName}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:12px;">
        <h2 style="color:#f59e0b;">Booking Request Received</h2>
        <p>Dear <strong>${patientName}</strong>,</p>
        <p>We've received your appointment request at <strong>${clinicName}</strong>. The clinic will confirm your slot shortly.</p>
        <div style="background:#fff;border-left:4px solid #f59e0b;padding:15px;border-radius:8px;margin:20px 0;">
          <p style="margin:0;font-size:1.1rem;"><strong>📅 First Appointment:</strong> ${formattedDate}</p>
        </div>
        ${recurringBlock}
        <p style="color:#64748b;">You'll receive another email once the clinic confirms your appointment. If you need to make changes, please contact the clinic directly.</p>
      </div>
    `
  });
};

const sendPaymentReceipt = async ({ to, patientName, clinicName, serviceName, amount, paymentId, orderId, dateTime, fromName }) => {
  const formattedDate = new Date(dateTime).toLocaleString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  const amountStr = `₹${Number(amount).toLocaleString('en-IN')}`;
  const paidOn = new Date().toLocaleString('en-US', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const row = (label, value) =>
    `<tr>
       <td style="padding:8px 0;color:#64748b;font-size:0.85rem;">${label}</td>
       <td style="padding:8px 0;color:#0f172a;font-size:0.85rem;font-weight:600;text-align:right;word-break:break-all;">${value}</td>
     </tr>`;
  await getResend().emails.send({
    from: from(fromName || clinicName),
    to: [to],
    subject: `Payment Receipt — ${clinicName}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:12px;">
        <div style="text-align:center;padding:8px 0 16px;">
          <div style="display:inline-block;background:#d1fae5;color:#10b981;font-weight:700;font-size:0.8rem;padding:6px 14px;border-radius:999px;">✓ PAYMENT SUCCESSFUL</div>
        </div>
        <h2 style="color:#0f172a;text-align:center;margin:0 0 4px;">${amountStr} paid</h2>
        <p style="text-align:center;color:#64748b;margin:0 0 20px;">Receipt from <strong>${clinicName}</strong></p>

        <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:18px 20px;margin:0 0 16px;">
          <table style="width:100%;border-collapse:collapse;">
            ${row('Patient', patientName)}
            ${serviceName ? row('Service', serviceName) : ''}
            ${row('Appointment', formattedDate)}
            ${row('Amount Paid', amountStr)}
            ${row('Paid On', paidOn)}
          </table>
        </div>

        <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:18px 20px;margin:0 0 16px;">
          <p style="margin:0 0 10px;font-weight:700;color:#0f172a;font-size:0.85rem;">Transaction Details</p>
          <table style="width:100%;border-collapse:collapse;">
            ${row('Payment ID', paymentId || '—')}
            ${row('Order ID', orderId || '—')}
          </table>
        </div>

        <p style="color:#94a3b8;font-size:0.78rem;text-align:center;margin:16px 0 0;">
          Keep this receipt for your records. For any questions about this payment, contact ${clinicName} directly.
        </p>
      </div>
    `
  });
};

const STATUS_META = {
  CONFIRMED: { color: '#10b981', label: 'Confirmed', heading: 'Appointment Confirmed!', body: 'Your appointment has been confirmed by the clinic. We look forward to seeing you.' },
  CANCELLED: { color: '#ef4444', label: 'Cancelled', heading: 'Appointment Cancelled', body: 'Your appointment has been cancelled. Please contact the clinic if you have questions.' },
  PENDING:   { color: '#f59e0b', label: 'Pending',   heading: 'Appointment Pending',   body: 'Your appointment is awaiting confirmation from the clinic.' },
};

const sendStatusUpdate = async ({ to, patientName, clinicName, dateTime, status, fromName, cancellationReason }) => {
  const formattedDate = new Date(dateTime).toLocaleString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  const meta = STATUS_META[status] || { color: '#64748b', label: status, heading: `Appointment ${status}`, body: '' };
  const reasonBlock = (status === 'CANCELLED' && cancellationReason)
    ? `<div style="background:#fef2f2;border-left:4px solid #ef4444;padding:15px;border-radius:8px;margin:20px 0;">
         <p style="margin:0;font-weight:700;color:#b91c1c;">Reason for cancellation</p>
         <p style="margin:6px 0 0;color:#7f1d1d;">${cancellationReason}</p>
       </div>`
    : '';
  await getResend().emails.send({
    from: from(fromName || clinicName),
    to: [to],
    subject: `Appointment ${meta.label} — ${clinicName}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:12px;">
        <h2 style="color:${meta.color};">${meta.heading}</h2>
        <p>Dear <strong>${patientName}</strong>,</p>
        <p>${meta.body}</p>
        <div style="background:#fff;border-left:4px solid ${meta.color};padding:15px;border-radius:8px;margin:20px 0;">
          <p style="margin:0;font-size:1.1rem;"><strong>📅 Date & Time:</strong> ${formattedDate}</p>
        </div>
        ${reasonBlock}
        <p style="color:#64748b;">If you need to make changes, please contact the clinic directly.</p>
      </div>
    `
  });
};

const sendReminder = async ({ to, patientName, clinicName, dateTime, fromName }) => {
  const formattedDate = new Date(dateTime).toLocaleString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  await getResend().emails.send({
    from: from(fromName || clinicName),
    to: [to],
    subject: `Reminder: Appointment tomorrow — ${clinicName}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:12px;">
        <h2 style="color:#2563eb;">Appointment Reminder</h2>
        <p>Dear <strong>${patientName}</strong>,</p>
        <p>You have an appointment at <strong>${clinicName}</strong> tomorrow.</p>
        <div style="background:#fff;border-left:4px solid #2563eb;padding:15px;border-radius:8px;margin:20px 0;">
          <p style="margin:0;font-size:1.1rem;"><strong>📅 Date & Time:</strong> ${formattedDate}</p>
        </div>
        <p>See you soon!</p>
      </div>
    `
  });
};

const sendRescheduleNotification = async ({ to, patientName, clinicName, dateTime, fromName, reason }) => {
  const formattedDate = new Date(dateTime).toLocaleString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  const reasonBlock = reason
    ? `<div style="background:#fffbeb;border-left:4px solid #f59e0b;padding:15px;border-radius:8px;margin:20px 0;">
         <p style="margin:0;font-weight:700;color:#b45309;">Reason</p>
         <p style="margin:6px 0 0;color:#92400e;">${reason}</p>
       </div>`
    : '';
  await getResend().emails.send({
    from: from(fromName || clinicName),
    to: [to],
    subject: `Appointment Rescheduled — ${clinicName}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:12px;">
        <h2 style="color:#f59e0b;">Appointment Rescheduled</h2>
        <p>Dear <strong>${patientName}</strong>,</p>
        <p>Your appointment at <strong>${clinicName}</strong> has been rescheduled to a new time.</p>
        <div style="background:#fff;border-left:4px solid #f59e0b;padding:15px;border-radius:8px;margin:20px 0;">
          <p style="margin:0;font-size:1.1rem;"><strong>📅 New Date & Time:</strong> ${formattedDate}</p>
        </div>
        ${reasonBlock}
        <p style="color:#64748b;">If you have any questions, please contact the clinic directly.</p>
      </div>
    `
  });
};

const sendUpiPaymentIssue = async ({ to, patientName, clinicName, dateTime, reference, fromName }) => {
  const formattedDate = new Date(dateTime).toLocaleString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  await getResend().emails.send({
    from: from(fromName || clinicName),
    to: [to],
    subject: `Action needed: UPI payment couldn't be verified — ${clinicName}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:12px;">
        <h2 style="color:#dc2626;">We couldn't verify your UPI payment</h2>
        <p>Dear <strong>${patientName}</strong>,</p>
        <p><strong>${clinicName}</strong> could not match the UPI reference you submitted${reference ? ` (<strong>${reference}</strong>)` : ''} for your appointment on <strong>${formattedDate}</strong>.</p>
        <div style="background:#fff;border-left:4px solid #dc2626;padding:15px;border-radius:8px;margin:20px 0;">
          <p style="margin:0;color:#991b1b;">Please open your appointment in the patient portal and <strong>update the UPI reference (UTR)</strong> with the correct 12-digit number from your UPI app — or pay again and enter the new reference.</p>
        </div>
        <p style="color:#64748b;">If you believe this is a mistake, please contact the clinic directly.</p>
      </div>
    `
  });
};

const sendPaymentConfirmed = async ({ to, patientName, clinicName, dateTime, amount, method, reference, fromName }) => {
  const formattedDate = new Date(dateTime).toLocaleString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  const amountStr = amount > 0 ? `₹${Number(amount).toLocaleString('en-IN')}` : '';
  await getResend().emails.send({
    from: from(fromName || clinicName),
    to: [to],
    subject: `Payment confirmed — ${clinicName}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:12px;">
        <div style="text-align:center;padding:8px 0 16px;">
          <div style="display:inline-block;background:#d1fae5;color:#10b981;font-weight:700;font-size:0.8rem;padding:6px 14px;border-radius:999px;">✓ PAYMENT CONFIRMED</div>
        </div>
        <p>Dear <strong>${patientName}</strong>,</p>
        <p><strong>${clinicName}</strong> has confirmed receipt of your ${amountStr ? `${amountStr} ` : ''}payment${method ? ` (${method})` : ''} for your appointment.</p>
        <div style="background:#fff;border-left:4px solid #10b981;padding:15px;border-radius:8px;margin:20px 0;">
          <p style="margin:0;"><strong>📅 Appointment:</strong> ${formattedDate}</p>
          ${reference ? `<p style="margin:8px 0 0;color:#64748b;font-size:0.85rem;">Reference: ${reference}</p>` : ''}
        </div>
        <p style="color:#64748b;">We look forward to seeing you. If you have any questions, please contact the clinic.</p>
      </div>
    `
  });
};

module.exports = { sendOtp, sendAppointmentConfirmation, sendStatusUpdate, sendReminder, sendRescheduleNotification, sendPaymentReceipt, sendUpiPaymentIssue, sendPaymentConfirmed };
