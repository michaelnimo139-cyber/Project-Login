/**
 * Authentication and Role-Based Authorization Middleware
 * Enforces server-side security checks:
 * 1. JWT verification (validates token signature, expiry, and payload integrity)
 * 2. Role-Based Access Control (RBAC) preventing unauthorized access to administrative resources
 * 3. Audit logging of all unauthorized access attempts
 */

const path = require('path');
const jwt = require('jsonwebtoken');
const { logSecurityEvent, EventTypes } = require('../utils/logger');

const { usersRepo } = require('../database/db');

const JWT_SECRET = process.env.JWT_SECRET || 'fallback_dev_jwt_secret_change_in_production';

/**
 * Extracts and verifies the JWT from HttpOnly cookie, Authorization header, or custom header.
 * Decodes user identity and role payload and feeds into req.user for RBAC checks.
 */
async function sessionMiddleware(req, res, next) {
  let token = req.cookies?.session_token || req.headers['x-session-token'];
  
  if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }

  if (!token) {
    req.user = null;
    return next();
  }

  let decoded;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch (err) {
    res.clearCookie('session_token');
    req.user = null;
    return next();
  }

  // Verify user exists and account is not locked
  const userRecord = await usersRepo.findById(decoded.userId);
  if (!userRecord || userRecord.status === 'locked') {
    res.clearCookie('session_token');
    req.user = null;
    return next();
  }

  req.user = {
    userId: decoded.userId,
    username: userRecord.username,
    email: userRecord.email,
    role: userRecord.role
  };
  next();
}

/**
 * Middleware: Requires the user to be authenticated.
 * Rejects unauthenticated requests with 401 or redirect.
 */
function requireAuth(req, res, next) {
  const isApi = req.xhr || req.headers.accept?.includes('json') || (req.originalUrl && req.originalUrl.startsWith('/api'));

  if (!req.user) {
    if (isApi) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required. Please log in.'
      });
    }
    return res.redirect('/login.html?message=Please log in to continue');
  }
  next();
}

/**
 * Middleware: Role-Based Access Control (RBAC).
 * Restricts access to specified roles (e.g., ['admin']).
 * Server-side enforced, not just interface-hidden!
 *
 * @param {string|string[]} allowedRoles - Role or array of roles permitted
 */
function requireRole(allowedRoles) {
  const roles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];

  return async (req, res, next) => {
    const isApi = req.xhr || req.headers.accept?.includes('json') || (req.originalUrl && req.originalUrl.startsWith('/api'));

    if (!req.user) {
      if (isApi) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required.'
        });
      }
      return res.redirect('/login.html');
    }

    if (!roles.includes(req.user.role)) {
      await logSecurityEvent({
        eventType: EventTypes.UNAUTHORIZED_ACCESS,
        userId: req.user.userId,
        username: req.user.username,
        ip: req.ip || req.socket.remoteAddress,
        status: 'FAILURE',
        details: `User with role '${req.user.role}' attempted to access restricted endpoint '${req.originalUrl}' (Required: ${roles.join(', ')})`
      });

      if (isApi) {
        return res.status(403).json({
          success: false,
          error: 'Access Denied: You do not have permission to access this resource.'
        });
      }
      return res.status(403).sendFile(path.join(__dirname, '..', 'public', 'unauthorized.html'));
    }

    next();
  };
}

module.exports = {
  sessionMiddleware,
  requireAuth,
  requireRole
};
