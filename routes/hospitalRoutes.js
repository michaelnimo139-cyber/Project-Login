/**
 * Hospital Management System Routes
 * Protected by authentication and role-based access control (RBAC)
 */

const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { db } = require('../database/db');

/**
 * 1. DOCTOR PORTAL
 * Only accessible by users with 'doctor' or 'admin' roles.
 */
router.get('/doctor/dashboard', requireAuth, requireRole(['doctor', 'admin']), (req, res) => {
    try {
        // Fetch appointments assigned to this doctor
        const stmt = db.prepare(`
            SELECT a.id, a.appointment_date, a.status, a.notes, p.phone, u.username as patient_name
            FROM appointments a
            JOIN patients p ON a.patient_id = p.id
            JOIN users u ON p.user_id = u.id
            WHERE a.doctor_id = ?
        `);
        const appointments = stmt.all(req.user.id);

        // Render your doctor view (or return JSON if building an API)
        res.render('doctor-dashboard', { user: req.user, appointments });
    } catch (err) {
        console.error('Error loading doctor dashboard:', err);
        res.status(500).send('Server Error');
    }
});

/**
 * JSON API Endpoint for Doctor Dashboard Data
 */
router.get('/api/doctor/data', requireAuth, requireRole(['doctor', 'admin']), (req, res) => {
    try {
        const stmt = db.prepare(`
            SELECT a.id, a.appointment_date, a.status, a.notes, p.phone, u.username as patient_name
            FROM appointments a
            JOIN patients p ON a.patient_id = p.id
            JOIN users u ON p.user_id = u.id
            WHERE a.doctor_id = ?
        `);
        const appointments = stmt.all(req.user.id);

        res.json({ user: req.user, appointments });
    } catch (err) {
        console.error('API Error loading doctor data:', err);
        res.status(500).json({ error: 'Server Error' });
    }
});

/**
 * 2. PATIENT PORTAL
 * Only accessible by users with 'patient' role.
 */
router.get('/patient/dashboard', requireAuth, requireRole(['patient']), (req, res) => {
    try {
        // Fetch patient medical profile and history
        const patientProfile = db.prepare('SELECT * FROM patients WHERE user_id = ?').get(req.user.id);
        
        const appointments = db.prepare(`
            SELECT a.appointment_date, a.status, a.notes, u.username as doctor_name
            FROM appointments a
            JOIN users u ON a.doctor_id = u.id
            WHERE a.patient_id = ?
        `).all(patientProfile ? patientProfile.id : 0);

        res.render('patient-dashboard', { user: req.user, profile: patientProfile, appointments });
    } catch (err) {
        console.error('Error loading patient dashboard:', err);
        res.status(500).send('Server Error');
    }
});

/**
 * 3. ADMIN HOSPITAL OVERVIEW
 * Only accessible by 'admin' role.
 */
router.get('/admin/hospital-overview', requireAuth, requireRole(['admin']), (req, res) => {
    try {
        const totalUsers = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
        const totalAppointments = db.prepare('SELECT COUNT(*) as count FROM appointments').get().count;

        res.render('admin-hospital', { user: req.user, totalUsers, totalAppointments });
    } catch (err) {
        console.error('Error loading admin overview:', err);
        res.status(500).send('Server Error');
    }
});
const { deletedDb } = require('../database/deletedDb');
const { exec } = require('child_process');

/**
 * 4. ADMIN SECURITY REPORTS DASHBOARD
 * Shows all users, hashes, salt/pepper architecture, and audit logs.
 */
router.get('/admin/reports', requireAuth, requireRole(['admin', 'auditor']), (req, res) => {
    try {
        // Fetch all active users with their security hashes and roles
        const users = db.prepare('SELECT id, username, email, role, password_hash FROM users').all();
        
        // Fetch audit logs tracking system activity
        const auditLogs = db.prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 50').all();

        // Check if template exists, otherwise return a rich JSON structure for the UI
        res.render('admin-reports', { 
            user: req.user, 
            users, 
            auditLogs,
            securityNote: "Secured via bcrypt (work factor 12) + HMAC-SHA256 peppering (PEPPER_SECRET)" 
        });
    } catch (err) {
        console.error('Error loading security reports:', err);
        res.status(500).send('Server Error');
    }
});

/**
 * 5. ADMIN DATABASE BACKUP TRIGGER BUTTON
 * Executes the backup script programmatically from the UI
 */
router.post('/admin/backup', requireAuth, requireRole(['admin']), (req, res) => {
    exec('node backup.js', (error, stdout, stderr) => {
        if (error) {
            console.error('Backup execution failed:', stderr);
            return res.status(500).json({ success: false, message: 'Backup snapshot failed', error: stderr });
        }
        res.json({ success: true, message: 'Database backup snapshot created successfully!' });
    });
});

/**
 * 6. ADMIN USER DELETION WITH DUAL-DATABASE MIGRATION
 * Archives user to deleted_users.sqlite before stripping from active database
 */
router.post('/admin/users/delete/:id', requireAuth, requireRole(['admin']), (req, res) => {
    const userId = req.params.id;
    const adminUser = req.user;

    try {
        // 1. Fetch user from active database
        const targetUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
        if (!targetUser) {
            return res.status(404).json({ success: false, message: 'User not found in active database.' });
        }

        // 2. Insert into secondary deleted_users database archive
        const archiveStmt = deletedDb.prepare(`
            INSERT INTO deleted_users (original_user_id, username, email, role, password_hash, deleted_by)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        archiveStmt.run(targetUser.id, targetUser.username, targetUser.email, targetUser.role, targetUser.password_hash, adminUser.username);

        // 3. Delete from active users database
        db.prepare('DELETE FROM users WHERE id = ?').run(userId);

        // 4. Record action in audit logs
        db.prepare(`
            INSERT INTO audit_logs (action, details, timestamp)
            VALUES (?, ?, CURRENT_TIMESTAMP)
        `).run('USER_ARCHIVED_AND_DELETED', `Admin ${adminUser.username} deleted user ${targetUser.username} and migrated to secondary database.`);

        res.json({ success: true, message: 'User securely deleted and archived to the secondary deleted users database.' });
    } catch (err) {
        console.error('Error processing secure user deletion:', err);
        res.status(500).json({ success: false, message: 'Server error during deletion migration.' });
    }
});
router.get('/api/admin/reports-data', requireAuth, requireRole(['admin', 'auditor']), (req, res) => {
    try {
        const users = db.prepare('SELECT id, username, email, role, password_hash FROM users').all();
        const auditLogs = db.prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 50').all();
        res.json({ user: req.user, users, auditLogs });
    } catch (err) {
        res.status(500).json({ error: 'Server error loading report data' });
    }
});

module.exports = router;