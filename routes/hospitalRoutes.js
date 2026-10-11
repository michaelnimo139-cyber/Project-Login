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

module.exports = router;