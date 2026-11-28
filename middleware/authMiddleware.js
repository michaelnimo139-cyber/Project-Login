/**
 * Authentication and Role-Based Access Control (RBAC) Middleware
 * Verifies active sessions and restricts endpoint access based on user roles.
 */

const { sessionsRepo } = require('../database/db'); // Adjust path to your db module if necessary

/**
 * Middleware to ensure the user is authenticated via an active session token.
 */
async function requireAuth(req, res, next) {
    // Check for session token in cookies, headers, or session store
    const token = req.cookies?.session_token || req.headers['authorization']?.split(' ')[1];

    if (!token) {
        return res.status(401).redirect('/login?error=unauthorized');
    }

    const session = await sessionsRepo.findSession(token);
    if (!session) {
        return res.status(401).clearCookie('session_token').redirect('/login?error=session_expired');
    }

    // Attach user information to request object for downstream use
    req.user = {
        id: session.user_id,
        username: session.username,
        email: session.email,
        role: session.role
    };

    next();
}

/**
 * Middleware factory to restrict access to specific hospital roles.
 * @param {string[]} allowedRoles - Array of allowed roles (e.g., ['admin', 'doctor'])
 */
function requireRole(allowedRoles) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).redirect('/login');
        }

        if (!allowedRoles.includes(req.user.role)) {
            return res.status(403).render('error', { 
                message: 'Access Denied: You do not have clearance to view this medical portal section.' 
            });
        }

        next();
    };
}

module.exports = {
    requireAuth,
    requireRole
};