const prisma = require('./db');

// Records who did what. It prints a line in the terminal and saves a row in the AuditLog table.
// Logging must never break the action it is describing: if the row cannot be saved (for example
// because the database table has not been created yet), the problem is printed and the
// action carries on.
function audit(req, action, details = {}) {
  const entry = {
    actorId: req.user.id,
    actorEmail: req.user.email ?? 'unknown',
    actorRole: req.user.role,
    action,
    details,
  };
  console.log('[AUDIT]', JSON.stringify({ at: new Date().toISOString(), ...entry }));

  try {
    return Promise.resolve(prisma.auditLog.create({ data: entry })).catch(report);
  } catch (err) {
    report(err);
    return Promise.resolve();
  }
}

function report(err) {
  const hint = /undefined/.test(err.message)
    ? ' Run "npx prisma db push" with the server stopped, then start it again.'
    : '';
  console.error(`Audit log could not be saved: ${err.message}.${hint}`);
}

module.exports = { audit };
