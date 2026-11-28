/**
 * Protected API Routes Module
 * Implements:
 * 1. User Dashboard APIs (Profile and personal activity logs)
 * 2. Admin Dashboard APIs (User management, system security audit logs, metrics)
 * 3. Server-side Role-Based Access Control (RBAC) enforcement
 */

const express = require('express');
const router = express.Router();
const { usersRepo, sessionsRepo, auditLogsRepo, db } = require('../database/db');
const { requireAuth, requireRole } = require('../middleware/auth');
const { logSecurityEvent, EventTypes } = require('../utils/logger');
const { hashPassword } = require('../utils/crypto');

/**
 * GET /api/user/profile
 * Accessible by any authenticated user.
 */
router.get('/user/profile', requireAuth, async (req, res) => {
  const user = await usersRepo.findById(req.user.userId);
  if (!user) {
    return res.status(404).json({ success: false, error: 'User not found.' });
  }

  const activity = await auditLogsRepo.getUserLogs(user.id, 15);

  return res.status(200).json({
    success: true,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
      status: user.status,
      createdAt: user.created_at,
      lastLogin: user.last_login
    },
    activity
  });
});

/**
 * GET /api/admin/overview
 * Accessible ONLY by Administrators (Role-Based Access Control).
 */
router.get('/admin/overview', requireAuth, requireRole('admin'), async (req, res) => {
  const users = await usersRepo.getAllUsers();
  const recentLogs = await auditLogsRepo.getRecentLogs(40);

  // Calculate system security metrics
  const totalUsers = users.length;
  const adminCount = users.filter(u => u.role === 'admin').length;
  const userCount = users.filter(u => u.role === 'patient').length;
  const lockedCount = users.filter(u => u.status === 'locked').length;

  const [activeRecent, failedLogins] = await Promise.all([
    db.execute({
      sql: "SELECT COUNT(*) as count FROM users WHERE last_login IS NOT NULL AND status = 'active' AND datetime(last_login) >= datetime('now', '-2 hours')"
    }),
    db.execute({ sql: "SELECT COUNT(*) as count FROM audit_logs WHERE status = 'FAILURE'" })
  ]);

  return res.status(200).json({
    success: true,
    metrics: {
      totalUsers,
      adminCount,
      userCount,
      lockedCount,
      activeSessions: activeRecent.rows[0].count,
      securityAlerts: failedLogins.rows[0].count
    },
    users,
    auditLogs: recentLogs
  });
});

/**
 * POST /api/admin/users/:id/role
 * Change a user's role (admin <-> user).
 * Restricted to administrators only.
 */
router.post('/admin/users/:id/role', requireAuth, requireRole('admin'), async (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const { newRole } = req.body;

  if (!['admin', 'doctor', 'nurse', 'patient'].includes(newRole)) {
    return res.status(400).json({ success: false, error: 'Invalid role specified.' });
  }

  const targetUser = await usersRepo.findById(targetId);
  if (!targetUser) {
    return res.status(404).json({ success: false, error: 'Target user not found.' });
  }

  // Prevent admin from removing their own admin privilege
  if (targetId === req.user.userId && newRole !== 'admin') {
    return res.status(400).json({
      success: false,
      error: 'You cannot revoke your own administrator privileges.'
    });
  }

  await usersRepo.updateUserRole(targetId, newRole);

  await logSecurityEvent({
    eventType: 'ROLE_UPDATED',
    userId: req.user.userId,
    username: req.user.username,
    ip: req.ip || req.socket.remoteAddress,
    status: 'SUCCESS',
    details: `Admin changed role of user '${targetUser.username}' (ID: ${targetId}) from '${targetUser.role}' to '${newRole}'`
  });

  return res.status(200).json({
    success: true,
    message: `User '${targetUser.username}' role updated to '${newRole}'.`
  });
});

/**
 * POST /api/admin/users/:id/status
 * Lock or unlock a user's account.
 * Restricted to administrators only.
 */
router.post('/admin/users/:id/status', requireAuth, requireRole('admin'), async (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const { status } = req.body;

  if (!['active', 'locked'].includes(status)) {
    return res.status(400).json({ success: false, error: 'Invalid status specified.' });
  }

  const targetUser = await usersRepo.findById(targetId);
  if (!targetUser) {
    return res.status(404).json({ success: false, error: 'Target user not found.' });
  }

  if (targetId === req.user.userId) {
    return res.status(400).json({ success: false, error: 'You cannot lock your own account.' });
  }

  await usersRepo.updateUserStatus(targetId, status);

  // If locked, immediately revoke all existing active sessions
  if (status === 'locked') {
    await sessionsRepo.deleteUserSessions(targetId);
  }

  await logSecurityEvent({
    eventType: status === 'locked' ? 'ACCOUNT_LOCKED' : 'ACCOUNT_UNLOCKED',
    userId: req.user.userId,
    username: req.user.username,
    ip: req.ip || req.socket.remoteAddress,
    status: 'SUCCESS',
    details: `Admin ${req.user.username} changed account status of '${targetUser.username}' (ID: ${targetId}) to '${status}'`
  });

  return res.status(200).json({
    success: true,
    message: `Account '${targetUser.username}' is now ${status}.`
  });
});

/**
 * POST /api/admin/users
 * Provision a new user account with a specified role (admin, doctor, nurse, patient).
 * Restricted to administrators only.
 */
router.post('/admin/users', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    let { username, email, password } = req.body;
    let role = req.body.role ? String(req.body.role).toLowerCase().trim() : '';

    if (!username || !email || !password || !role) {
      return res.status(400).json({
        success: false,
        error: 'Username, email, password, and role are required.'
      });
    }

    const cleanUsername = username.trim();
    const cleanEmail = email.trim().toLowerCase();
    const validRoles = ['admin', 'doctor', 'nurse', 'patient'];

    if (!validRoles.includes(role)) {
      return res.status(400).json({
        success: false,
        error: `Invalid role specified. Must be one of: ${validRoles.join(', ')}`
      });
    }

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

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({
        success: false,
        error: 'Please enter a valid email address.'
      });
    }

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

    // Hash password with Pepper (HMAC-SHA256) + Salt (bcrypt work factor 12)
    const passwordHash = await hashPassword(password);

    // Create user in primary database
    const newUserId = await usersRepo.createUser(cleanUsername, cleanEmail, passwordHash, role);

    await logSecurityEvent({
      eventType: EventTypes.REGISTER,
      userId: newUserId,
      username: cleanUsername,
      ip: req.ip || req.socket.remoteAddress,
      status: 'SUCCESS',
      details: `Admin ${req.user.username} provisioned new user '${cleanUsername}' with role '${role}' (Email: ${cleanEmail})`
    });

    return res.status(201).json({
      success: true,
      message: `User '${cleanUsername}' successfully created with role '${role}'.`,
      user: {
        id: newUserId,
        username: cleanUsername,
        email: cleanEmail,
        role
      }
    });
  } catch (err) {
    console.error('[ADMIN_CREATE_USER_ERROR]', err);
    return res.status(500).json({
      success: false,
      error: 'An internal server error occurred while creating the user.'
    });
  }
});

module.exports = router;
