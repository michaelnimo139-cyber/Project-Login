/**
 * Main Application Server Entry Point
 * Secure Login Authentication System
 * Features:
 *  - User Identification (unique username/email)
 *  - Password Authentication with Bcrypt Salt + Server Pepper (HMAC-SHA256)
 *  - Two-Factor Authentication (OTP with SHA-256 hashed storage & expiry)
 *  - Role-Based Access Control (Admin & User roles enforced on server)
 *  - Rate Limiting against Brute-Force Attacks
 *  - Security Audit Logging
 */

require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

const passport = require('passport');
const { initializeDatabase, seedDefaultUsers, twoFactorRepo, sessionsRepo } = require('./database/db');
const { initializePassport } = require('./config/passport');
const { sessionMiddleware, requireAuth, requireRole } = require('./middleware/auth');
const authRoutes = require('./routes/auth');
const apiRoutes = require('./routes/api');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
});

// Initialize SQLite database and seed default accounts
initializeDatabase();
seedDefaultUsers().catch(err => {
  console.error('[DB_SEED_ERROR] Failed to seed default accounts:', err);
});

// Initialize Passport for Google OAuth
initializePassport();

// Clean up expired tokens periodically (every 10 minutes)
setInterval(() => {
  twoFactorRepo.cleanupExpired();
  sessionsRepo.cleanupExpired();
}, 10 * 60 * 1000);

// Basic security and parsing middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser(process.env.SESSION_SECRET || 'dev_session_secret_key_123'));
app.use(passport.initialize());

// Attach session info to req.user for all incoming requests
app.use(sessionMiddleware);

// 1. Require your new hospital routes module
const hospitalRoutes = require('./routes/hospitalRoutes');

// 2. Mount the routes onto an endpoint path (e.g., /hospital)
app.use('/hospital', hospitalRoutes);

// Rate limiter for authentication endpoints to prevent brute-force attacks
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15-minute window
  max: 30, // Limit each IP to 30 requests per window
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many authentication attempts from this IP. Please wait 15 minutes before trying again.'
  }
});

// Mount Authentication & API routes
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api', apiRoutes);

/**
 * SERVER-SIDE PROTECTED PAGE GUARDS
 * Note: These routes are defined BEFORE express.static to prevent unauthorized access
 * to raw dashboard HTML files directly via static file serving.
 */
app.get('/admin-dashboard.html', requireAuth, requireRole('admin'), (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin-dashboard.html'));
});

app.get('/user-dashboard.html', requireAuth, (req, res) => {
  // If an admin navigates to user dashboard, allow or redirect
  res.sendFile(path.join(__dirname, 'public', 'user-dashboard.html'));
});

// Serve public static assets (CSS, client JS, public HTML files)
app.use(express.static(path.join(__dirname, 'public')));

// Root route handler: smart redirect based on login state
app.get('/', (req, res) => {
  if (req.user) {
    if (req.user.role === 'admin') {
      return res.redirect('/admin-dashboard.html');
    }
    return res.redirect('/user-dashboard.html');
  }
  res.redirect('/login.html');
});

// 404 handler
app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'), (err) => {
    if (err) {
      res.status(404).send('404 Page Not Found');
    }
  });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('[SERVER_ERROR]', err);
  res.status(500).json({
    success: false,
    error: 'An unexpected internal server error occurred.'
  });
});

app.listen(PORT, () => {
  console.log(`\n======================================================`);
  console.log(`  SECURE LOGIN & 2FA AUTHENTICATION SYSTEM STARTED`);
  console.log(`======================================================`);
  console.log(`  Server URL:       http://localhost:${PORT}`);
  console.log(`  Environment:      ${process.env.NODE_ENV || 'development'}`);
  console.log(`  Default Admin:    michaelnimo139@gmail / nimo@139`);
  console.log(`  Default User:     student_user / UserPass@2026`);
  console.log(`  Pepper Status:    ACTIVE (HMAC-SHA256 separate key)`);
  console.log(`  Salt Algorithm:   Bcrypt (Work Factor: 12)`);
  console.log(`  2FA Verification: Cryptographic 6-digit OTP (SHA-256 hashed)`);
  console.log(`  Authorization:    Server-side Role-Based Access Control (RBAC)`);
  console.log(`======================================================\n`);
});
