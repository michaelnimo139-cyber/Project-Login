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
const { initializeDatabase, seedDefaultUsers, twoFactorRepo, sessionsRepo, db } = require('./database/db');
const { deletedDb, initializeDeletedDatabase } = require('./database/deletedDb');
const { initializePassport } = require('./config/passport');
const { sessionMiddleware, requireAuth, requireRole } = require('./middleware/auth');
const authRoutes = require('./routes/auth');
const apiRoutes = require('./routes/api');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

const databaseReady = (async () => {
  await initializeDatabase();
  await initializeDeletedDatabase();
  await seedDefaultUsers();
})();

// Initialize Passport for Google OAuth
initializePassport();

if (!process.env.VERCEL) {
  setInterval(() => {
    Promise.all([twoFactorRepo.cleanupExpired(), sessionsRepo.cleanupExpired()])
      .catch(err => console.error('[DB_CLEANUP_ERROR] Failed to clean expired records:', err));
  }, 10 * 60 * 1000);
}

// Basic security and parsing middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser(process.env.SESSION_SECRET || 'dev_session_secret_key_123'));
app.use(passport.initialize());

// Attach session info to req.user for all incoming requests
app.use(async (req, res, next) => {
  try {
    await databaseReady;
    next();
  } catch (err) {
    next(err);
  }
});
app.use(sessionMiddleware);

// 1. Require your new hospital routes module
const hospitalRoutes = require('./routes/hospitalRoutes');

// 2. Mount the routes onto an endpoint path (e.g., /hospital)
app.use('/hospital', hospitalRoutes);
app.use('/hospital/api', apiRoutes);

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

// Cryptographic Audit Report Endpoint (Requirement #7)
app.get('/admin/crypto-report', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const result = await db.execute({ sql: 'SELECT id, username, email, role, password_hash FROM users' });
    const users = result.rows;
    const cryptoReport = users.map(user => ({
      username: user.username,
      role: user.role,
      storedHash: user.password_hash,
      workFactor: 12,
      pepperStatus: process.env.PEPPER_SECRET ? 'Active' : 'Inactive'
    }));
    res.json({ success: true, cryptoReport });
  } catch (err) {
    console.error('[CRYPTO_REPORT_ERROR]', err);
    res.status(500).json({ success: false, error: 'Failed to generate crypto report' });
  }
});

// Deleted Users Archive Endpoint
app.get('/admin/deleted-users', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const result = await deletedDb.execute({ sql: 'SELECT * FROM deleted_users ORDER BY id DESC' });
    res.json({ success: true, deletedUsers: result.rows });
  } catch (err) {
    console.error('[DELETED_USERS_ERROR]', err);
    res.status(500).json({ success: false, error: 'Failed to load deleted users' });
  }
});

app.get('/user-dashboard.html', requireAuth, requireRole('patient'), (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'user-dashboard.html'));
});

app.get('/admin-dashboard.html', requireAuth, requireRole('admin'), (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin-dashboard.html'));
});

app.get('/doctor-dashboard.html', requireAuth, requireRole('doctor'), (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'doctor-dashboard.html'));
});

app.get('/nurse-dashboard.html', requireAuth, requireRole('nurse'), (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'nurse-dashboard.html'));
});

// Serve public static assets (CSS, client JS, public HTML files)
app.use(express.static(path.join(__dirname, 'public')));

// Root route handler: smart redirect based on login state
app.get('/', (req, res) => {
  if (req.user) {
    if (req.user.role === 'admin') {
      return res.redirect('/admin-dashboard.html');
    }
    if (req.user.role === 'doctor') {
      return res.redirect('/doctor-dashboard.html');
    }
    if (req.user.role === 'nurse') {
      return res.redirect('/nurse-dashboard.html');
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

// Cryptographic Audit Report Endpoint (Requirement #7)


if (!process.env.VERCEL) {
  databaseReady.then(() => {
    app.listen(PORT, () => {
      console.log(`\n======================================================`);
      console.log(`  SECURE LOGIN & 2FA AUTHENTICATION SYSTEM STARTED`);
      console.log(`======================================================`);
      console.log(`  Server URL:        http://localhost:${PORT}`);
      console.log(`  Environment:       ${process.env.NODE_ENV || 'development'}`);
      console.log(`  Pepper Status:     ${process.env.PEPPER_SECRET ? 'ACTIVE' : 'INACTIVE'}`);
      console.log(`  Salt Algorithm:    Bcrypt (Work Factor: 12)`);
      console.log(`  2FA Verification: Cryptographic 6-digit OTP (SHA-256 hashed)`);
      console.log(`  Authorization:     Server-side Role-Based Access Control (RBAC)`);
      console.log(`======================================================\n`);
    });
  }).catch(err => {
    console.error('[DB_INIT_ERROR] Failed to initialize Turso databases:', err);
    process.exitCode = 1;
  });
}

module.exports = app;