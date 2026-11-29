/**
 * Authentication Routes Module
 * Implements:
 * 1. User Registration (Identification & unique constraint enforcement)
 * 2. Password Authentication (Salt + Pepper verification)
 * 3. Two-Factor Authentication (OTP generation, SHA-256 hashed storage, verification)
 * 4. JWT-based session management & Logout
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const passport = require('passport');
const router = express.Router();
const { usersRepo, twoFactorRepo } = require('../database/db');
const {
  hashPassword,
  verifyPassword,
  generateOtp,
  hashOtp,
  verifyOtp,
  generateSecureToken
} = require('../utils/crypto');
const { logSecurityEvent, EventTypes } = require('../utils/logger');
const { sessionMiddleware } = require('../middleware/auth');
const { sendOtpEmail } = require('../utils/mailer');
const { isGoogleOAuthConfigured } = require('../config/passport');

const OTP_EXPIRY_MS = (parseInt(process.env.OTP_EXPIRY_SECONDS, 10) || 300) * 1000;
const JWT_SECRET = process.env.JWT_SECRET || 'fallback_dev_jwt_secret_change_in_production';
const JWT_EXPIRY = process.env.JWT_EXPIRY || '2h';

function dashboardForRole(role) {
  if (role === 'admin') return '/admin-dashboard.html';
  if (role === 'doctor') return '/doctor-dashboard.html';
  if (role === 'nurse') return '/nurse-dashboard.html';
  return '/user-dashboard.html';
}

/**
 * POST /api/auth/register
 * Register a new user with unique username and email.
 */
router.post('/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;

    // Input Validation
    if (!username || !email || !password) {
      return res.status(400).json({
        success: false,
        error: 'Username, email, and password are required.'
      });
    }

    const cleanUsername = username.trim();
    const cleanEmail = email.trim().toLowerCase();
    const assignedRole = 'patient';

    // Username format check
    if (cleanUsername.length < 3 || cleanUsername.length > 30) {
      return res.status(400).json({
        success: false,
        error: 'Username must be between 3 and 30 characters long.'
      });
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(cleanUsername)) {
      return res.status(400).json({
        success: false,
        error: 'Username can only contain alphanumeric characters, underscores, and dashes.'
      });
    }

    // Email format check
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({
        success: false,
        error: 'Please enter a valid email address.'
      });
    }

    // Password strength check
    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        error: 'Password must be at least 8 characters long.'
      });
    }

    // Check if user already exists
    const existing = await usersRepo.findByUsernameOrEmail(cleanUsername, cleanEmail);
    if (existing) {
      const isSameEmail = existing.email.toLowerCase() === cleanEmail;
      return res.status(409).json({
        success: false,
        error: isSameEmail ? 'Email is already registered.' : 'Username is already taken.'
      });
    }

    // Hash password with Pepper (server secret) and Salt (bcrypt unique 128-bit salt)
    const passwordHash = await hashPassword(password);

    // Persist new user
    const newUserId = await usersRepo.createUser(cleanUsername, cleanEmail, passwordHash, assignedRole);

    // Audit log registration
    await logSecurityEvent({
      eventType: EventTypes.REGISTER,
      userId: newUserId,
      username: cleanUsername,
      ip: req.ip || req.socket.remoteAddress,
      status: 'SUCCESS',
      details: `New account registered with role '${assignedRole}' (Email: ${cleanEmail})`
    });

    return res.status(201).json({
      success: true,
      message: 'Account successfully created! You can now log in.'
    });
  } catch (err) {
    console.error('[AUTH_REGISTER_ERROR]', err);
    return res.status(500).json({
      success: false,
      error: 'An internal server error occurred during registration.'
    });
  }
});

/**
 * POST /api/auth/login
 * Step 1: Verify username/email and peppered/salted password.
 * Step 2: Trigger Two-Factor Authentication (OTP).
 */
router.post('/login', async (req, res) => {
  try {
    const { identifier, password } = req.body;

    if (!identifier || !password) {
      return res.status(400).json({
        success: false,
        error: 'Please enter your username/email and password.'
      });
    }

    const cleanIdentifier = identifier.trim();

    // Look up user by username or email
    const user = await usersRepo.findByLoginIdentifier(cleanIdentifier);

    if (!user) {
      await logSecurityEvent({
        eventType: EventTypes.LOGIN_PASSWORD_FAILED,
        username: cleanIdentifier,
        ip: req.ip || req.socket.remoteAddress,
        status: 'FAILURE',
        details: 'Attempted login with non-existent user identifier'
      });
      // Generic error message to prevent account enumeration
      return res.status(401).json({
        success: false,
        error: 'Invalid username/email or password.'
      });
    }

    // Check if account is locked
    if (user.status === 'locked') {
      await logSecurityEvent({
        eventType: EventTypes.LOGIN_PASSWORD_FAILED,
        userId: user.id,
        username: user.username,
        ip: req.ip || req.socket.remoteAddress,
        status: 'FAILURE',
        details: 'Login attempt on locked account'
      });
      return res.status(403).json({
        success: false,
        error: 'This account is locked. Please contact the system administrator.'
      });
    }

    // Verify password using Salt + Pepper
    const isPasswordValid = await verifyPassword(password, user.password_hash);
    if (!isPasswordValid) {
      await logSecurityEvent({
        eventType: EventTypes.LOGIN_PASSWORD_FAILED,
        userId: user.id,
        username: user.username,
        ip: req.ip || req.socket.remoteAddress,
        status: 'FAILURE',
        details: 'Incorrect password entered'
      });
      return res.status(401).json({
        success: false,
        error: 'Invalid username/email or password.'
      });
    }

    // Password passed! Initiate 2FA verification step
    await logSecurityEvent({
      eventType: EventTypes.LOGIN_PASSWORD_SUCCESS,
      userId: user.id,
      username: user.username,
      ip: req.ip || req.socket.remoteAddress,
      status: 'SUCCESS',
      details: 'Password verified successfully. Initiating Two-Factor Authentication.'
    });

    // Generate cryptographic 6-digit OTP
    const rawOtp = generateOtp();
    const hashedOtp = hashOtp(rawOtp);
    const tempToken = generateSecureToken(32);

    // Store hashed OTP in database with 5-minute expiration
    await twoFactorRepo.createPending2FA(user.id, tempToken, hashedOtp, OTP_EXPIRY_MS);

    // Log OTP generation
    await logSecurityEvent({
      eventType: EventTypes.OTP_GENERATED,
      userId: user.id,
      username: user.username,
      ip: req.ip || req.socket.remoteAddress,
      status: 'SUCCESS',
      details: `2FA OTP issued for user ${user.username} (Valid for ${OTP_EXPIRY_MS / 1000}s)`
    });

    // Asynchronously dispatch OTP via Nodemailer SMTP to user's registered email
    const mailResult = await sendOtpEmail({
      to: user.email,
      username: user.username,
      otp: rawOtp,
      expiryMinutes: OTP_EXPIRY_MS / 60000
    });
    if (mailResult && mailResult.error) {
      console.error('[AUTH_LOGIN_MAIL_ERROR] Failed to send OTP email:', mailResult.error);
    }

    // Console output for development and visual auditing
    console.log(`\n==================================================`);
    console.log(`[2FA OTP DISPATCH]`);
    console.log(`Recipient: ${user.username} <${user.email}>`);
    console.log(`One-Time Code (OTP): [ ${rawOtp} ]`);
    console.log(`Expires In: 5 minutes (${new Date(Date.now() + OTP_EXPIRY_MS).toLocaleTimeString()})`);
    console.log(`==================================================\n`);

    // Return response instructing frontend to show OTP verification step
    // otpPreview is included for seamless demonstration and testing
    return res.status(200).json({
      success: true,
      requires2FA: true,
      tempToken,
      otpPreview: rawOtp,
      user: {
        username: user.username,
        email: user.email
      },
      message: 'Password verified. Please enter the one-time verification code.'
    });
  } catch (err) {
    console.error('[AUTH_LOGIN_ERROR]', err);
    return res.status(500).json({
      success: false,
      error: 'An internal server error occurred during login.'
    });
  }
});

/**
 * POST /api/auth/verify-otp
 * Step 2 of 2FA: Verify the one-time code and create authenticated session.
 */
router.post('/verify-otp', async (req, res) => {
  try {
    const { tempToken, otp } = req.body;

    if (!tempToken || !otp) {
      return res.status(400).json({
        success: false,
        error: 'Session token and verification code are required.'
      });
    }

    const pending = await twoFactorRepo.findPendingByToken(tempToken);
    if (!pending) {
      return res.status(400).json({
        success: false,
        error: 'Invalid or expired 2FA session. Please return to login.'
      });
    }

    // Check expiration
    if (Date.now() > pending.expires_at) {
      await twoFactorRepo.deletePending(tempToken);
      await logSecurityEvent({
        eventType: EventTypes.OTP_EXPIRED,
        userId: pending.user_id,
        ip: req.ip || req.socket.remoteAddress,
        status: 'FAILURE',
        details: 'Submitted OTP has expired'
      });
      return res.status(400).json({
        success: false,
        error: 'The verification code has expired. Please log in again.'
      });
    }

    // Check remaining attempts
    if (pending.attempts_remaining <= 0) {
      await twoFactorRepo.deletePending(tempToken);
      await logSecurityEvent({
        eventType: EventTypes.OTP_MAX_ATTEMPTS_EXCEEDED,
        userId: pending.user_id,
        ip: req.ip || req.socket.remoteAddress,
        status: 'FAILURE',
        details: 'Exceeded maximum allowed OTP verification attempts'
      });
      return res.status(403).json({
        success: false,
        error: 'Maximum verification attempts exceeded. Please log in again.'
      });
    }

    // Verify OTP using constant-time comparison
    const isOtpValid = verifyOtp(otp.trim(), pending.hashed_otp);
    if (!isOtpValid) {
      const updated = await twoFactorRepo.decrementAttempts(tempToken);
      const remaining = updated ? updated.attempts_remaining : 0;

      await logSecurityEvent({
        eventType: EventTypes.OTP_FAILED,
        userId: pending.user_id,
        ip: req.ip || req.socket.remoteAddress,
        status: 'FAILURE',
        details: `Incorrect OTP entered. Remaining attempts: ${remaining}`
      });

      if (remaining <= 0) {
        await twoFactorRepo.deletePending(tempToken);
        return res.status(403).json({
          success: false,
          error: 'Invalid code. Maximum attempts exceeded. Please log in again.'
        });
      }

      return res.status(400).json({
        success: false,
        error: `Incorrect verification code. ${remaining} attempt(s) remaining.`
      });
    }

    // OTP Verification Succeeded!
    const user = await usersRepo.findById(pending.user_id);
    if (!user) {
      return res.status(500).json({ success: false, error: 'User record not found.' });
    }

    // Clean up temporary 2FA token
    await twoFactorRepo.deletePending(tempToken);

    // Update user's last login timestamp
    await usersRepo.updateLastLogin(user.id);

    // Generate signed JSON Web Token (JWT) encoding user identity and authorization role
    const token = jwt.sign(
      {
        userId: user.id,
        username: user.username,
        email: user.email,
        role: user.role
      },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRY }
    );

    // Audit log successful authentication
    await logSecurityEvent({
      eventType: EventTypes.OTP_SUCCESS,
      userId: user.id,
      username: user.username,
      ip: req.ip || req.socket.remoteAddress,
      status: 'SUCCESS',
      details: `Full 2FA authentication completed for role '${user.role}'`
    });

    await logSecurityEvent({
      eventType: EventTypes.SESSION_CREATED,
      userId: user.id,
      username: user.username,
      ip: req.ip || req.socket.remoteAddress,
      status: 'SUCCESS',
      details: `JWT session token issued for user ${user.username} (Role: ${user.role})`
    });

    // Set secure HttpOnly cookie containing the JWT
    const cookieMaxAge = 2 * 60 * 60 * 1000;
    res.cookie('session_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: cookieMaxAge
    });

    // Determine target dashboard based on Role-Based Access Control
    const redirectUrl = dashboardForRole(user.role);

    return res.status(200).json({
      success: true,
      message: 'Two-factor verification successful!',
      token,
      redirectUrl,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role
      }
    });
  } catch (err) {
    console.error('[AUTH_VERIFY_OTP_ERROR]', err);
    return res.status(500).json({
      success: false,
      error: 'An internal server error occurred during OTP verification.'
    });
  }
});

/**
 * POST /api/auth/resend-otp
 * Regenerates a fresh OTP for the current pending session.
 */
router.post('/resend-otp', async (req, res) => {
  try {
    const { tempToken } = req.body;
    if (!tempToken) {
      return res.status(400).json({ success: false, error: 'Session token required.' });
    }

    const pending = await twoFactorRepo.findPendingByToken(tempToken);
    if (!pending) {
      return res.status(400).json({ success: false, error: 'Session expired. Please log in again.' });
    }

    const user = await usersRepo.findById(pending.user_id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User record not found.' });
    }
    const rawOtp = generateOtp();
    const hashedOtp = hashOtp(rawOtp);

    await twoFactorRepo.createPending2FA(user.id, tempToken, hashedOtp, OTP_EXPIRY_MS);

    // Await OTP resend dispatch so Vercel does not freeze the function before Resend finishes
    const resendMailResult = await sendOtpEmail({
      to: user.email,
      username: user.username,
      otp: rawOtp,
      expiryMinutes: OTP_EXPIRY_MS / 60000
    });
    if (resendMailResult && resendMailResult.error) {
      console.error('[AUTH_RESEND_MAIL_ERROR] Failed to resend OTP email:', resendMailResult.error);
    }

    console.log(`\n[2FA RESEND] Recipient: ${user.username} <${user.email}> | New OTP: [ ${rawOtp} ]\n`);

    await logSecurityEvent({
      eventType: EventTypes.OTP_GENERATED,
      userId: user.id,
      username: user.username,
      ip: req.ip || req.socket.remoteAddress,
      status: 'SUCCESS',
      details: `New 2FA OTP re-issued for ${user.username}`
    });

    return res.status(200).json({
      success: true,
      otpPreview: rawOtp,
      message: 'A new verification code has been dispatched.'
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Failed to resend code.' });
  }
});

/**
 * POST /api/auth/logout
 * Clears JWT session cookie and records audit event.
 */
router.post('/logout', sessionMiddleware, async (req, res) => {
  if (req.user) {
    await logSecurityEvent({
      eventType: EventTypes.LOGOUT,
      userId: req.user.userId,
      username: req.user.username,
      ip: req.ip || req.socket.remoteAddress,
      status: 'SUCCESS',
      details: 'User logged out successfully'
    });
  }

  res.clearCookie('session_token');
  return res.status(200).json({
    success: true,
    message: 'Logged out successfully.'
  });
});

/**
 * GET /api/auth/me
 * Retrieves current authenticated user session data.
 */
router.get('/me', sessionMiddleware, async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ success: false, error: 'Not authenticated' });
  }
  const user = await usersRepo.findById(req.user.userId);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Not authenticated' });
  }
  return res.status(200).json({
    success: true,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
      createdAt: user.created_at,
      lastLogin: user.last_login
    }
  });
});

/**
 * GET /api/auth/google
 * Initiates the Google OAuth 2.0 authentication flow.
 */
router.get('/google', (req, res, next) => {
  if (!isGoogleOAuthConfigured()) {
    return res.redirect('/login.html?message=' + encodeURIComponent('Google OAuth is not configured in .env. Please set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.'));
  }
  passport.authenticate('google', {
    scope: ['profile', 'email'],
    session: false
  })(req, res, next);
});

/**
 * GET /api/auth/google/callback
 * Google OAuth 2.0 redirection handler.
 * Verifies profile, checks/creates user, issues HttpOnly JWT cookie, and redirects to dashboard.
 */
router.get('/google/callback', (req, res, next) => {
  if (!isGoogleOAuthConfigured()) {
    return res.redirect('/login.html?message=' + encodeURIComponent('Google OAuth is not configured in .env.'));
  }

  passport.authenticate('google', { session: false }, async (err, user, info) => {
    if (err) {
      console.error('[GOOGLE_OAUTH_CALLBACK_ERROR]', err);
      return res.redirect('/login.html?message=' + encodeURIComponent('Google sign-in error: ' + err.message));
    }

    if (!user) {
      const errorMsg = info?.message || 'Google authentication was not completed.';
      return res.redirect('/login.html?message=' + encodeURIComponent(errorMsg));
    }

    // Issue standard secure JSON Web Token (JWT)
    const token = jwt.sign(
      {
        userId: user.id,
        username: user.username,
        email: user.email,
        role: user.role
      },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRY }
    );

    // Set secure HttpOnly cookie containing the JWT
    const cookieMaxAge = 2 * 60 * 60 * 1000;
    res.cookie('session_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: cookieMaxAge
    });

    await logSecurityEvent({
      eventType: EventTypes.SESSION_CREATED,
      userId: user.id,
      username: user.username,
      ip: req.ip || req.socket.remoteAddress,
      status: 'SUCCESS',
      details: `JWT session token issued via Google OAuth for user ${user.username} (Role: ${user.role})`
    });

    // Redirect to authorized dashboard based on RBAC role
    const redirectUrl = dashboardForRole(user.role);
    return res.redirect(redirectUrl);
  })(req, res, next);
});

module.exports = router;
