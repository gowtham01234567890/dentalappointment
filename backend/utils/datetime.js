// Convert "YYYY-MM-DD" + "HH:MM" in a given IANA timezone to a UTC Date.
function clinicLocalToUtc(dateStr, timeStr, timezone) {
  const ref = new Date(`${dateStr}T${timeStr}:00Z`);
  const inTzStr = new Intl.DateTimeFormat('sv', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).format(ref).replace(' ', 'T');
  const inTzUtc = new Date(inTzStr + 'Z');
  return new Date(2 * ref.getTime() - inTzUtc.getTime());
}

module.exports = { clinicLocalToUtc };
