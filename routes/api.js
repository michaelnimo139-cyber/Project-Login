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
const { logSecurityEvent } = require('../utils/logger');

/**
 * GET /api/user/profile
 * Accessible by any authenticated user.
 */
router.get('/user/profile', requireAuth, (req, res) => {
  const user = usersRepo.findById(req.user.userId);
  if (!user) {
    return res.status(404).json({ success: false, error: 'User not found.' });
  }

  const activity = auditLogsRepo.getUserLogs(user.id, 15);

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
router.get('/admin/overview', requireAuth, requireRole('admin'), (req, res) => {
  const users = usersRepo.getAllUsers();
  const recentLogs = auditLogsRepo.getRecentLogs(40);

  // Calculate system security metrics
  const totalUsers = users.length;
  const adminCount = users.filter(u => u.role === 'admin').length;
  const userCount = users.filter(u => u.role === 'user').length;
  const lockedCount = users.filter(u => u.status === 'locked').length;

  const activeRecent = db.prepare("SELECT COUNT(*) as count FROM users WHERE last_login IS NOT NULL AND status = 'active' AND datetime(last_login) >= datetime('now', '-2 hours')").get();
  const failedLogins = db.prepare("SELECT COUNT(*) as count FROM audit_logs WHERE status = 'FAILURE'").get();

  return res.status(200).json({
    success: true,
    metrics: {
      totalUsers,
      adminCount,
      userCount,
      lockedCount,
      activeSessions: activeRecent ? activeRecent.count : 0,
      securityAlerts: failedLogins.count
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
router.post('/admin/users/:id/role', requireAuth, requireRole('admin'), (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const { newRole } = req.body;

  if (!['admin', 'user'].includes(newRole)) {
    return res.status(400).json({ success: false, error: 'Invalid role specified.' });
  }

  const targetUser = usersRepo.findById(targetId);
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

  usersRepo.updateUserRole(targetId, newRole);

  logSecurityEvent({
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
router.post('/admin/users/:id/status', requireAuth, requireRole('admin'), (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const { status } = req.body;

  if (!['active', 'locked'].includes(status)) {
    return res.status(400).json({ success: false, error: 'Invalid status specified.' });
  }

  const targetUser = usersRepo.findById(targetId);
  if (!targetUser) {
    return res.status(404).json({ success: false, error: 'Target user not found.' });
  }

  if (targetId === req.user.userId) {
    return res.status(400).json({ success: false, error: 'You cannot lock your own account.' });
  }

  usersRepo.updateUserStatus(targetId, status);

  // If locked, immediately revoke all existing active sessions
  if (status === 'locked') {
    sessionsRepo.deleteUserSessions(targetId);
  }

  logSecurityEvent({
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

module.exports = router;
