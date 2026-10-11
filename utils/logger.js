/**
 * Security Audit Logging Module
 * Records security-sensitive authentication and authorization events to:
 * 1. The persistent database (audit_logs table)
 * 2. The server console with timestamps and severity tags
 */

let dbInstance = null;

function setDatabase(db) {
  dbInstance = db;
}

const EventTypes = {
  REGISTER: 'USER_REGISTRATION',
  LOGIN_PASSWORD_SUCCESS: 'PASSWORD_VERIFICATION_SUCCESS',
  LOGIN_PASSWORD_FAILED: 'PASSWORD_VERIFICATION_FAILURE',
  OTP_GENERATED: '2FA_OTP_GENERATED',
  OTP_SUCCESS: '2FA_OTP_VERIFICATION_SUCCESS',
  OTP_FAILED: '2FA_OTP_VERIFICATION_FAILURE',
  OTP_EXPIRED: '2FA_OTP_EXPIRED',
  OTP_MAX_ATTEMPTS: '2FA_OTP_MAX_ATTEMPTS_EXCEEDED',
  SESSION_CREATED: 'SESSION_CREATED',
  LOGOUT: 'USER_LOGOUT',
  UNAUTHORIZED_ACCESS: 'UNAUTHORIZED_ACCESS_ATTEMPT',
  RATE_LIMIT_TRIGGERED: 'RATE_LIMIT_EXCEEDED'
};

function logSecurityEvent({ eventType, userId = null, username = null, ip = '127.0.0.1', status = 'INFO', details = '' }) {
  const timestamp = new Date().toISOString();
  
  // Format console log with clear visual indicators
  const prefix = status === 'SUCCESS' ? '[SEC:OK]' : status === 'FAILURE' ? '[SEC:FAIL]' : '[SEC:WARN]';
  console.log(`${prefix} ${timestamp} | Event: ${eventType} | User: ${username || 'anonymous'} (ID: ${userId || 'N/A'}) | IP: ${ip} | Details: ${details}`);

  // Persist to database if initialized
  if (dbInstance) {
    try {
      const insert = dbInstance.prepare(`
        INSERT INTO audit_logs (user_id, username, event_type, ip_address, status, details, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
      `);
      insert.run(userId, username, eventType, ip, status, details);
    } catch (err) {
      console.error('[LOGGER_ERROR] Failed to write audit log to database:', err.message);
    }
  }
}

module.exports = {
  setDatabase,
  logSecurityEvent,
  EventTypes
};
