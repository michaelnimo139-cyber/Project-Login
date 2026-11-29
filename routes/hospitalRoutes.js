/**
 * Hospital Management System Routes
 * Protected by authentication and role-based access control (RBAC)
 */

const express = require('express');
const { randomBytes } = require('crypto');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/auth');
const { db, withTransaction } = require('../database/db');
const { logSecurityEvent } = require('../utils/logger');
const { deletedDb } = require('../database/deletedDb');

const TRIAGE_PRIORITIES = ['routine', 'urgent', 'emergency'];

class ClinicalError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

function routeError(res, err, operation) {
    if (err instanceof ClinicalError) {
        return res.status(err.status).json({ success: false, error: err.message });
    }
    console.error(`[HOSPITAL_${operation}_ERROR]`, err);
    return res.status(500).json({ success: false, error: `Failed to ${operation.toLowerCase()}.` });
}

function httpError(message, status) {
    return new ClinicalError(message, status);
}

function parseId(value) {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function optionalNumber(value, min, max, label) {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > max) {
        throw httpError(`${label} must be a number between ${min} and ${max}.`, 400);
    }
    return number;
}

function textInput(value, label, maxLength, required = false) {
    if (value === undefined || value === null || value === '') {
        if (required) throw httpError(`${label} is required.`, 400);
        return null;
    }
    if (typeof value !== 'string') throw httpError(`${label} must be text.`, 400);
    const text = value.trim();
    if (!text && required) throw httpError(`${label} is required.`, 400);
    if (text.length > maxLength) throw httpError(`${label} must be ${maxLength} characters or fewer.`, 400);
    return text || null;
}

async function auditClinicalAction(req, eventType, details) {
    await logSecurityEvent({
        eventType,
        userId: req.user.userId,
        username: req.user.username,
        ip: req.ip || req.socket.remoteAddress,
        status: 'SUCCESS',
        details
    });
}

async function assignBed(transaction, bedId, patientId, assignedBy, doctorId = null) {
    const patientResult = await transaction.execute({
        sql: 'SELECT id, status FROM patients WHERE id = ?',
        args: [patientId]
    });
    const bedResult = await transaction.execute({
        sql: 'SELECT id, status, patient_id FROM wards_beds WHERE id = ?',
        args: [bedId]
    });
    const patient = patientResult.rows[0];
    const bed = bedResult.rows[0];
    if (!patient) throw httpError('Patient not found.', 404);
    if (patient.status === 'discharged') throw httpError('A discharged patient cannot be assigned a bed.', 409);
    if (!bed) throw httpError('Bed not found.', 404);
    if (bed.status === 'occupied' && Number(bed.patient_id) !== patientId) {
        throw httpError('Bed is already occupied.', 409);
    }

    await transaction.execute({
        sql: `UPDATE wards_beds
              SET status = 'occupied', patient_id = ?, assigned_by = ?, updated_at = CURRENT_TIMESTAMP
              WHERE id = ?`,
        args: [patientId, assignedBy, bedId]
    });
    await transaction.execute({
        sql: `UPDATE wards_beds
              SET status = 'available', patient_id = NULL, assigned_by = NULL, updated_at = CURRENT_TIMESTAMP
              WHERE patient_id = ? AND id != ?`,
        args: [patientId, bedId]
    });
    await transaction.execute({
        sql: `UPDATE bed_assignments
              SET released_at = CURRENT_TIMESTAMP
              WHERE patient_id = ? AND bed_id != ? AND released_at IS NULL`,
        args: [patientId, bedId]
    });

    const activeAssignment = await transaction.execute({
        sql: 'SELECT id FROM bed_assignments WHERE bed_id = ? AND patient_id = ? AND released_at IS NULL',
        args: [bedId, patientId]
    });
    if (!activeAssignment.rows.length) {
        await transaction.execute({
            sql: 'INSERT INTO bed_assignments (bed_id, patient_id, assigned_by) VALUES (?, ?, ?)',
            args: [bedId, patientId, assignedBy]
        });
    }

    await transaction.execute({
        sql: `UPDATE patients SET status = 'admitted',
              assigned_doctor_id = COALESCE(?, assigned_doctor_id) WHERE id = ?`,
        args: [doctorId, patientId]
    });
}

router.post('/patients', requireAuth, requireRole('nurse'), async (req, res) => {
    try {
        const body = req.body || {};
        const fullName = textInput(body.fullName, 'Full name', 200, true);
        const gender = textInput(body.gender, 'Gender', 40, true);
        const chiefComplaint = textInput(body.chiefComplaint, 'Chief complaint', 2000, true);
        const phone = textInput(body.phone, 'Phone', 40);
        const emergencyContact = textInput(body.emergencyContact, 'Emergency contact', 120);
        const insuranceId = textInput(body.insuranceId, 'Insurance ID', 100);
        const patientAge = optionalNumber(body.age, 0, 130, 'Age');
        if (patientAge === null) {
            return res.status(400).json({
                success: false,
                error: 'Full name, age, gender, and chief complaint are required.'
            });
        }

        const patientCode = `PT-${Date.now().toString(36).toUpperCase()}-${randomBytes(6).toString('hex').toUpperCase()}`;
        const result = await db.execute({
            sql: `INSERT INTO patients
                  (patient_code, full_name, age, gender, phone, emergency_contact, insurance_id,
                   chief_complaint, status, triage_priority, created_by)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting_triage', 'routine', ?)`,
            args: [
                patientCode,
                fullName,
                patientAge,
                gender,
                phone,
                emergencyContact,
                insuranceId,
                chiefComplaint,
                req.user.userId
            ]
        });
        const patientId = Number(result.lastInsertRowid);
        await auditClinicalAction(req, 'PATIENT_REGISTERED', `Registered patient ${patientCode}.`);
        return res.status(201).json({ success: true, patientId, patientCode });
    } catch (err) {
        return routeError(res, err, 'register patient');
    }
});

router.get('/patients', requireAuth, requireRole(['nurse', 'doctor', 'admin']), async (req, res) => {
    try {
        const result = await db.execute({
            sql: `SELECT p.*, u.username AS assigned_doctor
                  FROM patients p LEFT JOIN users u ON u.id = p.assigned_doctor_id
                  WHERE p.status != 'discharged'
                  ORDER BY CASE p.triage_priority
                    WHEN 'emergency' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END,
                    p.created_at ASC`
        });
        return res.json({ success: true, patients: result.rows });
    } catch (err) {
        return routeError(res, err, 'load patients');
    }
});

router.get('/queue', requireAuth, requireRole('doctor'), async (req, res) => {
    try {
        const doctorId = req.user.userId;
        const result = await db.execute({
            sql: `SELECT p.*, u.username AS assigned_doctor,
                    (SELECT v.blood_pressure FROM vitals v
                     WHERE v.patient_id = p.id ORDER BY v.recorded_at DESC, v.id DESC LIMIT 1) AS blood_pressure,
                    (SELECT v.heart_rate FROM vitals v
                     WHERE v.patient_id = p.id ORDER BY v.recorded_at DESC, v.id DESC LIMIT 1) AS heart_rate,
                    (SELECT v.temperature FROM vitals v
                     WHERE v.patient_id = p.id ORDER BY v.recorded_at DESC, v.id DESC LIMIT 1) AS temperature,
                    (SELECT v.spo2 FROM vitals v
                     WHERE v.patient_id = p.id ORDER BY v.recorded_at DESC, v.id DESC LIMIT 1) AS spo2
                  FROM patients p LEFT JOIN users u ON u.id = p.assigned_doctor_id
                  WHERE p.status IN ('waiting_triage', 'waiting_doctor')
                    AND (? IS NULL OR p.assigned_doctor_id IS NULL OR p.assigned_doctor_id = ?)
                    AND NOT EXISTS (
                      SELECT 1 FROM consultations c
                      WHERE c.patient_id = p.id
                        AND (p.assigned_doctor_id IS NULL OR c.doctor_id = p.assigned_doctor_id)
                    )
                  ORDER BY CASE p.triage_priority
                    WHEN 'emergency' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END,
                    p.created_at ASC`,
            args: [doctorId, doctorId]
        });
        return res.json({ success: true, queue: result.rows });
    } catch (err) {
        return routeError(res, err, 'load doctor queue');
    }
});

router.post('/patients/:id/vitals', requireAuth, requireRole('nurse'), async (req, res) => {
    try {
        const patientId = parseId(req.params.id);
        if (!patientId) return res.status(400).json({ success: false, error: 'Invalid patient ID.' });

        const body = req.body || {};
        const bloodPressure = textInput(body.bloodPressure, 'Blood pressure', 20);
        const notes = textInput(body.notes, 'Nursing notes', 2000);
        const heartRate = optionalNumber(body.heartRate, 20, 250, 'Heart rate');
        const temperature = optionalNumber(body.temperature, 25, 45, 'Temperature');
        const spo2 = optionalNumber(body.spo2, 0, 100, 'SpO2');
        const weight = optionalNumber(body.weight, 0, 500, 'Weight');
        if (![bloodPressure, heartRate, temperature, spo2, weight].some(value => value !== undefined && value !== null && value !== '')) {
            return res.status(400).json({ success: false, error: 'Enter at least one vital sign.' });
        }
        if (bloodPressure && !/^\d{2,3}\/\d{2,3}$/.test(bloodPressure)) {
            return res.status(400).json({ success: false, error: 'Blood pressure must use systolic/diastolic format, such as 120/80.' });
        }
        const priority = body.triagePriority || 'routine';
        if (!TRIAGE_PRIORITIES.includes(priority)) {
            return res.status(400).json({ success: false, error: 'Invalid triage priority.' });
        }

        await withTransaction(async transaction => {
            const patient = await transaction.execute({
                sql: 'SELECT id, status FROM patients WHERE id = ?',
                args: [patientId]
            });
            if (!patient.rows.length) throw httpError('Patient not found.', 404);
            if (patient.rows[0].status === 'discharged') throw httpError('Cannot update a discharged patient.', 409);

            await transaction.execute({
                sql: `INSERT INTO vitals
                      (patient_id, blood_pressure, heart_rate, temperature, spo2, weight, notes, recorded_by)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                args: [
                    patientId,
                    bloodPressure,
                    heartRate,
                    temperature,
                    spo2,
                    weight,
                    notes,
                    req.user.userId
                ]
            });
            await transaction.execute({
                sql: `UPDATE patients SET triage_priority = ?,
                      status = CASE WHEN status = 'waiting_triage' THEN 'waiting_doctor' ELSE status END
                      WHERE id = ?`,
                args: [priority, patientId]
            });
        });
        await auditClinicalAction(req, 'VITALS_RECORDED', `Recorded vital signs for patient #${patientId}; triage priority ${priority}.`);
        return res.status(201).json({ success: true, message: 'Vitals recorded and triage updated.' });
    } catch (err) {
        return routeError(res, err, 'record vitals');
    }
});

router.get('/beds', requireAuth, requireRole(['nurse', 'doctor', 'admin']), async (req, res) => {
    try {
        const result = await db.execute({
            sql: `SELECT b.*, p.patient_code, p.full_name
                  FROM wards_beds b LEFT JOIN patients p ON p.id = b.patient_id
                  ORDER BY b.ward_name, b.bed_number`
        });
        return res.json({ success: true, beds: result.rows });
    } catch (err) {
        return routeError(res, err, 'load beds');
    }
});

router.post('/beds/:id/assign', requireAuth, requireRole('nurse'), async (req, res) => {
    try {
        const bedId = parseId(req.params.id);
        const patientId = parseId((req.body || {}).patientId);
        if (!bedId || !patientId) {
            return res.status(400).json({ success: false, error: 'Valid bed and patient IDs are required.' });
        }
        await withTransaction(transaction => assignBed(transaction, bedId, patientId, req.user.userId));
        await auditClinicalAction(req, 'BED_ASSIGNED', `Assigned bed #${bedId} to patient #${patientId}.`);
        return res.json({ success: true, message: 'Bed assigned successfully.' });
    } catch (err) {
        return routeError(res, err, 'assign bed');
    }
});

router.get('/prescriptions/pending', requireAuth, requireRole('nurse'), async (req, res) => {
    try {
        const result = await db.execute({
            sql: `SELECT rx.*, p.patient_code, p.full_name, u.username AS prescribing_doctor
                  FROM prescriptions rx
                  JOIN patients p ON p.id = rx.patient_id
                  JOIN users u ON u.id = rx.doctor_id
                  WHERE rx.status = 'pending'
                  ORDER BY rx.created_at ASC`
        });
        return res.json({ success: true, prescriptions: result.rows });
    } catch (err) {
        return routeError(res, err, 'load pending prescriptions');
    }
});

router.patch('/prescriptions/:id/administer', requireAuth, requireRole('nurse'), async (req, res) => {
    try {
        const prescriptionId = parseId(req.params.id);
        if (!prescriptionId) return res.status(400).json({ success: false, error: 'Invalid prescription ID.' });
        const result = await db.execute({
            sql: `UPDATE prescriptions SET status = 'administered', administered_by = ?,
                  administered_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'`,
            args: [req.user.userId, prescriptionId]
        });
        if (!result.rowsAffected) {
            const existing = await db.execute({
                sql: 'SELECT status FROM prescriptions WHERE id = ?',
                args: [prescriptionId]
            });
            if (!existing.rows.length) return res.status(404).json({ success: false, error: 'Prescription not found.' });
            return res.status(409).json({ success: false, error: 'Prescription has already been administered.' });
        }
        await auditClinicalAction(req, 'PRESCRIPTION_ADMINISTERED', `Administered prescription #${prescriptionId}.`);
        return res.json({ success: true, message: 'Prescription marked as administered.' });
    } catch (err) {
        return routeError(res, err, 'administer prescription');
    }
});

router.post('/patients/:id/consultations', requireAuth, requireRole('doctor'), async (req, res) => {
    try {
        const patientId = parseId(req.params.id);
        const body = req.body || {};
        const symptoms = textInput(body.symptoms, 'Symptoms', 4000, true);
        const diagnosis = textInput(body.diagnosis, 'Diagnosis', 4000, true);
        const treatmentPlan = textInput(body.treatmentPlan, 'Treatment plan', 4000, true);
        const labOrders = textInput(body.labOrders, 'Lab orders', 2000);
        if (!patientId) {
            return res.status(400).json({
                success: false,
                error: 'Valid patient ID is required.'
            });
        }

        const consultation = await withTransaction(async transaction => {
            const patient = await transaction.execute({
                sql: 'SELECT id, status FROM patients WHERE id = ?',
                args: [patientId]
            });
            if (!patient.rows.length) throw httpError('Patient not found.', 404);
            if (patient.rows[0].status === 'discharged') throw httpError('Cannot add a consultation to a discharged patient.', 409);

            const result = await transaction.execute({
                sql: `INSERT INTO consultations
                      (patient_id, doctor_id, symptoms, diagnosis, treatment_plan, lab_orders)
                      VALUES (?, ?, ?, ?, ?, ?)`,
                args: [patientId, req.user.userId, symptoms, diagnosis, treatmentPlan, labOrders]
            });
            await transaction.execute({
                sql: 'UPDATE patients SET assigned_doctor_id = ? WHERE id = ?',
                args: [req.user.userId, patientId]
            });
            return Number(result.lastInsertRowid);
        });
        await auditClinicalAction(req, 'CONSULTATION_CREATED', `Recorded consultation #${consultation} for patient #${patientId}.`);
        return res.status(201).json({ success: true, consultationId: consultation });
    } catch (err) {
        return routeError(res, err, 'save consultation');
    }
});

router.post('/patients/:id/prescriptions', requireAuth, requireRole('doctor'), async (req, res) => {
    try {
        const patientId = parseId(req.params.id);
        const body = req.body || {};
        const medicationName = textInput(body.medicationName, 'Medication name', 200, true);
        const dosage = textInput(body.dosage, 'Dosage', 100, true);
        const frequency = textInput(body.frequency, 'Frequency', 100, true);
        const duration = textInput(body.duration, 'Duration', 100, true);
        if (!patientId) {
            return res.status(400).json({
                success: false,
                error: 'Valid patient ID is required.'
            });
        }
        const patient = await db.execute({ sql: 'SELECT status FROM patients WHERE id = ?', args: [patientId] });
        if (!patient.rows.length) return res.status(404).json({ success: false, error: 'Patient not found.' });
        if (patient.rows[0].status === 'discharged') {
            return res.status(409).json({ success: false, error: 'Cannot prescribe medication to a discharged patient.' });
        }

        const result = await db.execute({
            sql: `INSERT INTO prescriptions
                  (patient_id, doctor_id, medication_name, dosage, frequency, duration)
                  VALUES (?, ?, ?, ?, ?, ?)`,
            args: [patientId, req.user.userId, medicationName, dosage, frequency, duration]
        });
        await auditClinicalAction(req, 'PRESCRIPTION_CREATED', `Created prescription #${result.lastInsertRowid} for patient #${patientId}.`);
        return res.status(201).json({ success: true, prescriptionId: Number(result.lastInsertRowid) });
    } catch (err) {
        return routeError(res, err, 'create prescription');
    }
});

router.post('/patients/:id/admit', requireAuth, requireRole('doctor'), async (req, res) => {
    try {
        const patientId = parseId(req.params.id);
        const bedId = parseId((req.body || {}).bedId);
        if (!patientId || !bedId) return res.status(400).json({ success: false, error: 'Patient and bed IDs are required.' });
        await withTransaction(transaction => assignBed(transaction, bedId, patientId, req.user.userId, req.user.userId));
        await auditClinicalAction(req, 'PATIENT_ADMITTED', `Admitted patient #${patientId} to bed #${bedId}.`);
        return res.json({ success: true, message: 'Patient admitted and bed assigned.' });
    } catch (err) {
        return routeError(res, err, 'admit patient');
    }
});

router.post('/patients/:id/discharge', requireAuth, requireRole('doctor'), async (req, res) => {
    try {
        const patientId = parseId(req.params.id);
        if (!patientId) return res.status(400).json({ success: false, error: 'Invalid patient ID.' });
        await withTransaction(async transaction => {
            const patient = await transaction.execute({
                sql: 'SELECT id, status FROM patients WHERE id = ?',
                args: [patientId]
            });
            if (!patient.rows.length) throw httpError('Patient not found.', 404);
            if (patient.rows[0].status === 'discharged') throw httpError('Patient is already discharged.', 409);

            await transaction.execute({
                sql: `UPDATE wards_beds SET status = 'available', patient_id = NULL,
                      assigned_by = NULL, updated_at = CURRENT_TIMESTAMP WHERE patient_id = ?`,
                args: [patientId]
            });
            await transaction.execute({
                sql: `UPDATE bed_assignments SET released_at = CURRENT_TIMESTAMP
                      WHERE patient_id = ? AND released_at IS NULL`,
                args: [patientId]
            });
            await transaction.execute({
                sql: `UPDATE patients SET status = 'discharged' WHERE id = ?`,
                args: [patientId]
            });
        });
        await auditClinicalAction(req, 'PATIENT_DISCHARGED', `Discharged patient #${patientId} and released assigned beds.`);
        return res.json({ success: true, message: 'Patient discharged and bed released.' });
    } catch (err) {
        return routeError(res, err, 'discharge patient');
    }
});

router.get('/patients/:id/record', requireAuth, requireRole(['doctor', 'nurse', 'admin']), async (req, res) => {
    try {
        const patientId = parseId(req.params.id);
        if (!patientId) return res.status(400).json({ success: false, error: 'Invalid patient ID.' });
        const [patientResult, vitalsResult, consultationsResult, prescriptionsResult, bedHistoryResult, bedResult] = await Promise.all([
            db.execute({
                sql: `SELECT p.*, u.username AS assigned_doctor
                      FROM patients p LEFT JOIN users u ON u.id = p.assigned_doctor_id
                      WHERE p.id = ?`,
                args: [patientId]
            }),
            db.execute({
                sql: `SELECT v.*, u.username AS recorded_by_name FROM vitals v
                      LEFT JOIN users u ON u.id = v.recorded_by
                      WHERE v.patient_id = ? ORDER BY v.recorded_at DESC, v.id DESC`,
                args: [patientId]
            }),
            db.execute({
                sql: `SELECT c.*, u.username AS doctor_name FROM consultations c
                      LEFT JOIN users u ON u.id = c.doctor_id
                      WHERE c.patient_id = ? ORDER BY c.created_at DESC, c.id DESC`,
                args: [patientId]
            }),
            db.execute({
                sql: `SELECT rx.*, d.username AS doctor_name, n.username AS administered_by_name
                      FROM prescriptions rx
                      LEFT JOIN users d ON d.id = rx.doctor_id
                      LEFT JOIN users n ON n.id = rx.administered_by
                      WHERE rx.patient_id = ? ORDER BY rx.created_at DESC, rx.id DESC`,
                args: [patientId]
            }),
            db.execute({
                sql: `SELECT ba.*, b.ward_name, b.bed_number, a.username AS assigned_by_name
                      FROM bed_assignments ba
                      JOIN wards_beds b ON b.id = ba.bed_id
                      LEFT JOIN users a ON a.id = ba.assigned_by
                      WHERE ba.patient_id = ? ORDER BY ba.assigned_at DESC, ba.id DESC`,
                args: [patientId]
            }),
            db.execute({
                sql: `SELECT id, ward_name, bed_number, status, updated_at FROM wards_beds
                      WHERE patient_id = ?`,
                args: [patientId]
            })
        ]);
        if (!patientResult.rows.length) return res.status(404).json({ success: false, error: 'Patient not found.' });
        return res.json({
            success: true,
            record: {
                patient: patientResult.rows[0],
                vitals: vitalsResult.rows,
                consultations: consultationsResult.rows,
                prescriptions: prescriptionsResult.rows,
                bedHistory: bedHistoryResult.rows,
                currentBed: bedResult.rows[0] || null
            }
        });
    } catch (err) {
        return routeError(res, err, 'load patient record');
    }
});

router.get('/stats', requireAuth, requireRole(['doctor', 'nurse', 'admin']), async (req, res) => {
    try {
        const [patients, beds, prescriptions] = await Promise.all([
            db.execute({
                sql: `SELECT
                      COUNT(*) AS total,
                      COALESCE(SUM(CASE WHEN status = 'waiting_triage' THEN 1 ELSE 0 END), 0) AS waiting_triage,
                      COALESCE(SUM(CASE WHEN status = 'waiting_doctor' THEN 1 ELSE 0 END), 0) AS waiting_doctor,
                      COALESCE(SUM(CASE WHEN status = 'admitted' THEN 1 ELSE 0 END), 0) AS admitted,
                      COALESCE(SUM(CASE WHEN triage_priority = 'emergency' AND status != 'discharged' THEN 1 ELSE 0 END), 0) AS emergencies
                      FROM patients WHERE status != 'discharged'`
            }),
            db.execute({
                sql: `SELECT
                      COALESCE(SUM(CASE WHEN status = 'available' THEN 1 ELSE 0 END), 0) AS available,
                      COALESCE(SUM(CASE WHEN status = 'occupied' THEN 1 ELSE 0 END), 0) AS occupied
                      FROM wards_beds`
            }),
            db.execute({ sql: "SELECT COUNT(*) AS pending FROM prescriptions WHERE status = 'pending'" })
        ]);
        return res.json({
            success: true,
            stats: {
                ...patients.rows[0],
                ...beds.rows[0],
                pending_prescriptions: prescriptions.rows[0].pending
            }
        });
    } catch (err) {
        return routeError(res, err, 'load hospital stats');
    }
});

router.get('/admin/audit', requireAuth, requireRole('admin'), async (req, res) => {
    try {
        const result = await db.execute({
            sql: `SELECT id, user_id, username, event_type, ip_address, status, details, timestamp
                  FROM audit_logs ORDER BY id DESC LIMIT 100`
        });
        return res.json({ success: true, auditLogs: result.rows });
    } catch (err) {
        return routeError(res, err, 'load clinical audit overview');
    }
});

/**
 * 1. DOCTOR PORTAL
 * Only accessible by users with 'doctor' or 'admin' roles.
 */
router.get('/doctor/dashboard', requireAuth, requireRole(['doctor', 'admin']), async (req, res) => {
    try {
        const result = await db.execute({
            sql: `
            SELECT a.id, a.appointment_date, a.status, a.notes, p.phone, u.username as patient_name
            FROM appointments a
            JOIN patient_profiles p ON a.patient_id = p.id
            JOIN users u ON p.user_id = u.id
            WHERE a.doctor_id = ?
        `,
            args: [req.user.userId]
        });
        const appointments = result.rows;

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
router.get('/api/doctor/data', requireAuth, requireRole(['doctor', 'admin']), async (req, res) => {
    try {
        const result = await db.execute({
            sql: `
            SELECT a.id, a.appointment_date, a.status, a.notes, p.phone, u.username as patient_name
            FROM appointments a
            JOIN patient_profiles p ON a.patient_id = p.id
            JOIN users u ON p.user_id = u.id
            WHERE a.doctor_id = ?
        `,
            args: [req.user.userId]
        });
        const appointments = result.rows;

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
router.get('/patient/dashboard', requireAuth, requireRole(['patient']), async (req, res) => {
    try {
        const profileResult = await db.execute({
            sql: 'SELECT * FROM patient_profiles WHERE user_id = ?',
            args: [req.user.userId]
        });
        const patientProfile = profileResult.rows[0];

        const appointmentsResult = await db.execute({
            sql: `
            SELECT a.appointment_date, a.status, a.notes, u.username as doctor_name
            FROM appointments a
            JOIN users u ON a.doctor_id = u.id
            WHERE a.patient_id = ?
        `,
            args: [patientProfile ? patientProfile.id : 0]
        });

        res.render('patient-dashboard', { user: req.user, profile: patientProfile, appointments: appointmentsResult.rows });
    } catch (err) {
        console.error('Error loading patient dashboard:', err);
        res.status(500).send('Server Error');
    }
});

/**
 * 3. ADMIN HOSPITAL OVERVIEW
 * Only accessible by 'admin' role.
 */
router.get('/admin/hospital-overview', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const [usersResult, appointmentsResult] = await Promise.all([
            db.execute({ sql: 'SELECT COUNT(*) as count FROM users' }),
            db.execute({ sql: 'SELECT COUNT(*) as count FROM appointments' })
        ]);
        const totalUsers = usersResult.rows[0].count;
        const totalAppointments = appointmentsResult.rows[0].count;

        res.render('admin-hospital', { user: req.user, totalUsers, totalAppointments });
    } catch (err) {
        console.error('Error loading admin overview:', err);
        res.status(500).send('Server Error');
    }
});
/**
 * 4. ADMIN SECURITY REPORTS DASHBOARD
 * Shows all users, hashes, salt/pepper architecture, and audit logs.
 */
router.get('/admin/reports', requireAuth, requireRole(['admin', 'auditor']), async (req, res) => {
    try {
        // Fetch all active users with their security hashes and roles
        const usersResult = await db.execute({ sql: 'SELECT id, username, email, role, password_hash FROM users' });
        const users = usersResult.rows;
        
        // Fetch audit logs tracking system activity
        const auditResult = await db.execute({ sql: 'SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 50' });
        const auditLogs = auditResult.rows;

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
 * Exports a JSON snapshot directly from the live database.
 */
router.post('/admin/backup', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const tableResult = await db.execute({
            sql: `SELECT name FROM sqlite_master
                  WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
                  ORDER BY name`
        });
        const tableNames = tableResult.rows.map(row => row.name);
        const tables = Object.create(null);
        const recordCounts = Object.create(null);

        for (const tableName of tableNames) {
            const escapedName = tableName.replace(/"/g, '""');
            const result = await db.execute({ sql: `SELECT * FROM "${escapedName}"` });
            tables[tableName] = result.rows;
            recordCounts[tableName] = result.rows.length;
        }

        const exportedAt = new Date().toISOString();
        await db.execute({
            sql: `INSERT INTO audit_logs (user_id, username, event_type, ip_address, status, details, timestamp)
                  VALUES (?, ?, 'DATABASE_BACKUP_CREATED', ?, 'SUCCESS', ?, datetime('now'))`,
            args: [
                req.user.userId,
                req.user.username,
                req.ip || req.socket.remoteAddress,
                `Exported snapshot of ${tableNames.length} database tables.`
            ]
        });

        if (Object.prototype.hasOwnProperty.call(tables, 'audit_logs')) {
            const auditLogs = await db.execute({ sql: 'SELECT * FROM "audit_logs"' });
            tables.audit_logs = auditLogs.rows;
            recordCounts.audit_logs = auditLogs.rows.length;
        }

        const snapshot = { exportedAt, recordCounts, tables };
        const serializedSnapshot = JSON.stringify(snapshot, (_, value) => (
            typeof value === 'bigint' ? value.toString() : value
        ));

        return res.status(200).json({
            success: true,
            message: 'Database snapshot exported successfully.',
            snapshot: JSON.parse(serializedSnapshot)
        });
    } catch (err) {
        console.error('[DATABASE_BACKUP_ERROR]', err);
        return res.status(500).json({
            success: false,
            error: 'Failed to export the database snapshot.'
        });
    }
});

/**
 * 6. ADMIN USER DELETION WITH DUAL-DATABASE MIGRATION
 * Archives user to the deleted-users Turso database before removing the active account
 */
router.post('/admin/users/delete/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    const userId = req.params.id;
    const adminUser = req.user;

    try {
        // 1. Fetch user from active database
        const targetResult = await db.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [userId] });
        const targetUser = targetResult.rows[0];
        if (!targetUser) {
            return res.status(404).json({ success: false, message: 'User not found in active database.' });
        }

        // 2. Insert into secondary deleted_users database archive
        await deletedDb.execute({
            sql: `INSERT INTO deleted_users (original_user_id, username, email, role, password_hash, deleted_by)
                  VALUES (?, ?, ?, ?, ?, ?)`,
            args: [targetUser.id, targetUser.username, targetUser.email, targetUser.role, targetUser.password_hash, adminUser.username]
        });

        // 3. Delete from active users database
        await db.execute({ sql: 'DELETE FROM users WHERE id = ?', args: [userId] });

        // 4. Record action in audit logs
        await db.execute({
            sql: `INSERT INTO audit_logs (user_id, username, event_type, ip_address, status, details, timestamp)
                  VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
            args: [
                adminUser.userId,
                adminUser.username,
                'USER_ARCHIVED_AND_DELETED',
                req.ip || req.socket.remoteAddress,
                'SUCCESS',
                `Admin ${adminUser.username} deleted user ${targetUser.username} and migrated to secondary database.`
            ]
        });

        res.json({ success: true, message: 'User securely deleted and archived to the secondary deleted users database.' });
    } catch (err) {
        console.error('Error processing secure user deletion:', err);
        res.status(500).json({ success: false, message: 'Server error during deletion migration.' });
    }
});
router.get('/api/admin/reports-data', requireAuth, requireRole(['admin', 'auditor']), async (req, res) => {
    try {
        const usersResult = await db.execute({
            sql: 'SELECT id, username, email, role, password_hash, created_at, status FROM users'
        });
        const users = usersResult.rows.map(u => {
            // Deconstruct bcrypt hash: $2a$12$22_char_salt31_char_hash
            const parts = u.password_hash ? u.password_hash.split('$') : [];
            const algorithm = parts[1] ? `bcrypt (${parts[1]})` : 'bcrypt';
            const rounds = parts[2] ? `Work Factor ${parts[2]}` : 'Cost 12';
            const salt = parts[3] ? parts[3].slice(0, 22) : 'Embedded Unique Salt';
            return {
                id: u.id,
                username: u.username,
                email: u.email,
                role: u.role,
                status: u.status,
                created_at: u.created_at,
                password_hash: u.password_hash,
                algorithm,
                rounds,
                salt,
                pepper_applied: 'HMAC-SHA256 (PEPPER_SECRET)',
                architecture: 'HMAC-SHA256(password, PEPPER_SECRET) -> bcrypt(hash, salt_rounds: 12)'
            };
        });
        const auditResult = await db.execute({ sql: 'SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 50' });
        const auditLogs = auditResult.rows;
        res.json({
            user: req.user,
            users,
            auditLogs,
            securityDetails: {
                pepperMechanism: 'HMAC-SHA256 Server-Side Pepper (process.env.PEPPER_SECRET)',
                saltMechanism: 'Bcrypt Per-User 128-bit Cryptographic Salt (Cost: 12)',
                storage: 'Hashes stored in the primary Turso database; secondary archive is isolated in Turso'
            }
        });
    } catch (err) {
        console.error('Error loading admin report data:', err);
        res.status(500).json({ error: 'Server error loading report data' });
    }
});

module.exports = router;