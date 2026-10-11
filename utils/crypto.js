/**
 * Cryptographic Utility Module
 * Handles:
 *  1. Server-side pepper key integration via HMAC-SHA256
 *  2. Salt generation and password hashing via bcrypt (work factor: 12)
 *  3. Cryptographically secure 6-digit One-Time Password (OTP) generation
 *  4. OTP hashing (SHA-256) and constant-time verification to prevent timing attacks
 *  5. Cryptographically secure token generation for sessions and 2FA staging
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');

// Ensure PEPPER_SECRET is configured
const PEPPER_SECRET = process.env.PEPPER_SECRET || 'fallback_development_pepper_key_change_in_production_32b';
const BCRYPT_SALT_ROUNDS = 12;

/**
 * Combines the plaintext password with the server-side pepper using HMAC-SHA256.
 * Advantages:
 * - Server pepper is stored strictly in environment variables, separate from database.
 * - Produces a fixed 64-character hexadecimal digest, eliminating bcrypt's 72-byte truncation risk.
 * - Protects hashes from offline rainbow-table or dictionary cracking if database is leaked.
 *
 * @param {string} password - Raw password provided by user
 * @returns {string} - HMAC-SHA256 peppered hex string
 */
function pepperPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Password must be a non-empty string');
  }
  return crypto.createHmac('sha256', PEPPER_SECRET).update(password).digest('hex');
}

/**
 * Hashes a password using salt and pepper.
 * Salt is automatically generated uniquely for each user by bcrypt.
 *
 * @param {string} plainPassword - Plaintext password
 * @returns {Promise<string>} - Bcrypt hash containing embedded unique salt
 */
async function hashPassword(plainPassword) {
  const peppered = pepperPassword(plainPassword);
  // Bcrypt automatically generates a unique 128-bit cryptographically secure salt
  return await bcrypt.hash(peppered, BCRYPT_SALT_ROUNDS);
}

/**
 * Verifies a plaintext password against the stored bcrypt hash.
 *
 * @param {string} plainPassword - Plaintext password submitted by user
 * @param {string} storedHash - Bcrypt hash stored in the database
 * @returns {Promise<boolean>} - True if valid, false otherwise
 */
async function verifyPassword(plainPassword, storedHash) {
  try {
    const peppered = pepperPassword(plainPassword);
    return await bcrypt.compare(peppered, storedHash);
  } catch (err) {
    return false;
  }
}

/**
 * Generates a cryptographically secure 6-digit One-Time Password (OTP).
 * Uses crypto.randomInt for uniform distribution.
 *
 * @returns {string} - 6-digit numeric OTP string (e.g., "492817")
 */
function generateOtp() {
  const code = crypto.randomInt(100000, 1000000);
  return code.toString();
}

/**
 * Hashes an OTP using SHA-256 before saving to database.
 * Never store plaintext OTPs in storage.
 *
 * @param {string} otp - 6-digit OTP code
 * @returns {string} - SHA-256 hex digest
 */
function hashOtp(otp) {
  return crypto.createHash('sha256').update(otp.trim()).digest('hex');
}

/**
 * Verifies a submitted OTP against the stored SHA-256 hash using constant-time comparison.
 *
 * @param {string} submittedOtp - The OTP entered by the user
 * @param {string} storedHashedOtp - The SHA-256 hash stored in database
 * @returns {boolean} - True if valid, false otherwise
 */
function verifyOtp(submittedOtp, storedHashedOtp) {
  if (!submittedOtp || !storedHashedOtp) return false;
  const candidateHash = hashOtp(submittedOtp);
  const bufA = Buffer.from(candidateHash, 'hex');
  const bufB = Buffer.from(storedHashedOtp, 'hex');

  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Generates a cryptographically secure random token (hex string).
 * Used for session tokens and temporary 2FA staging tokens.
 *
 * @param {number} bytes - Number of random bytes (default: 32 -> 64 hex chars)
 * @returns {string} - Random hex string
 */
function generateSecureToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = {
  pepperPassword,
  hashPassword,
  verifyPassword,
  generateOtp,
  hashOtp,
  verifyOtp,
  generateSecureToken,
};
