const adminClinicalEscape = value => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

async function loadAdminClinicalWorkspace() {
  const alertBox = document.getElementById('clinicalAdminAlert');
  try {
    const [statsResponse, patientsResponse, auditResponse] = await Promise.all([
      fetch('/hospital/stats', { credentials: 'same-origin' }),
      fetch('/hospital/patients', { credentials: 'same-origin' }),
      fetch('/hospital/admin/audit', { credentials: 'same-origin' })
    ]);

    if ([statsResponse, patientsResponse, auditResponse].some(response => response.status === 401)) {
      window.location.href = '/login.html?message=Please log in to continue.';
      return;
    }
    if ([statsResponse, patientsResponse, auditResponse].some(response => response.status === 403)) {
      window.location.href = '/unauthorized.html';
      return;
    }
    if (![statsResponse, patientsResponse, auditResponse].every(response => response.ok)) {
      throw new Error('One or more clinical administration requests failed.');
    }

    const [statsData, patientsData, auditData] = await Promise.all([
      statsResponse.json(),
      patientsResponse.json(),
      auditResponse.json()
    ]);

    const stats = statsData.stats;
    const values = {
      adminWaitingTriage: stats.waiting_triage,
      adminWaitingDoctor: stats.waiting_doctor,
      adminEmergencyCount: stats.emergencies,
      adminAdmittedCount: stats.admitted,
      adminAvailableBeds: stats.available,
      adminPendingPrescriptions: stats.pending_prescriptions
    };
    Object.entries(values).forEach(([id, value]) => {
      document.getElementById(id).textContent = value ?? 0;
    });

    renderAdminClinicalPatients(patientsData.patients);
    renderAdminClinicalAudit(auditData.auditLogs);
    if (alertBox) alertBox.hidden = true;
  } catch (error) {
    console.error('[ADMIN_CLINICAL_WORKSPACE_ERROR]', error);
    if (alertBox) {
      alertBox.className = 'alert alert-danger';
      alertBox.textContent = 'Could not load live clinical operations data.';
      alertBox.hidden = false;
    }
  }
}

function renderAdminClinicalPatients(patients) {
  const tbody = document.getElementById('adminPatientsBody');
  if (!patients.length) {
    tbody.innerHTML = '<tr><td colspan="6">No active patients.</td></tr>';
    return;
  }
  tbody.innerHTML = patients.map(patient => `
    <tr>
      <td><strong>${adminClinicalEscape(patient.patient_code)}</strong><br>${adminClinicalEscape(patient.full_name)}</td>
      <td>${adminClinicalEscape(patient.chief_complaint)}</td>
      <td><span class="clinical-priority priority-${adminClinicalEscape(patient.triage_priority)}">${adminClinicalEscape(patient.triage_priority)}</span></td>
      <td>${adminClinicalEscape(patient.status)}</td>
      <td>${adminClinicalEscape(patient.assigned_doctor || 'Unassigned')}</td>
      <td><button class="btn btn-outline btn-sm" type="button" data-admin-chart="${patient.id}">Open chart</button></td>
    </tr>
  `).join('');
}

function renderAdminClinicalAudit(logs) {
  const tbody = document.getElementById('clinicalAuditBody');
  if (!logs.length) {
    tbody.innerHTML = '<tr><td colspan="4">No audit events recorded.</td></tr>';
    return;
  }
  tbody.innerHTML = logs.map(log => `
    <tr>
      <td>${adminClinicalEscape(new Date(log.timestamp).toLocaleString())}</td>
      <td>${adminClinicalEscape(log.username || 'System')}</td>
      <td>${adminClinicalEscape(log.event_type)}</td>
      <td>${adminClinicalEscape(log.details || '')}</td>
    </tr>
  `).join('');
}

async function openAdminPatientChart(patientId) {
  try {
    const response = await fetch(`/hospital/patients/${patientId}/record`, { credentials: 'same-origin' });
    const data = await response.json();
    if (!response.ok || !data.success) {
      throw new Error(data.error || 'Unable to load patient chart.');
    }
    const record = data.record;
    const patient = record.patient;
    const content = document.getElementById('patientChartContent');
    const vitals = record.vitals.map(vital => `
      <p>${adminClinicalEscape(new Date(vital.recorded_at).toLocaleString())} · BP ${adminClinicalEscape(vital.blood_pressure || '—')} · HR ${adminClinicalEscape(vital.heart_rate ?? '—')} · Temp ${adminClinicalEscape(vital.temperature ?? '—')}°C · SpO₂ ${adminClinicalEscape(vital.spo2 ?? '—')}% · ${adminClinicalEscape(vital.notes || '')}</p>
    `).join('') || '<p class="clinical-empty">No vitals recorded.</p>';
    const consultations = record.consultations.map(item => `
      <article class="clinical-card"><strong>${adminClinicalEscape(item.diagnosis)}</strong>
      <p>${adminClinicalEscape(item.created_at)} · ${adminClinicalEscape(item.doctor_name)} · ${adminClinicalEscape(item.symptoms)}</p>
      <p>${adminClinicalEscape(item.treatment_plan)} · Labs: ${adminClinicalEscape(item.lab_orders || 'None')}</p></article>
    `).join('') || '<p class="clinical-empty">No consultations recorded.</p>';
    const prescriptions = record.prescriptions.map(item => `
      <p>${adminClinicalEscape(item.medication_name)} · ${adminClinicalEscape(item.dosage)} · ${adminClinicalEscape(item.frequency)} · ${adminClinicalEscape(item.duration)} · ${adminClinicalEscape(item.status)}</p>
    `).join('') || '<p class="clinical-empty">No prescriptions recorded.</p>';
    const beds = record.bedHistory.map(item => `
      <p>${adminClinicalEscape(item.ward_name)} · ${adminClinicalEscape(item.bed_number)} · ${adminClinicalEscape(item.assigned_at)}${item.released_at ? ` · Released ${adminClinicalEscape(item.released_at)}` : ' · Current stay'}</p>
    `).join('') || '<p class="clinical-empty">No bed assignments recorded.</p>';

    document.getElementById('patientChartTitle').textContent = `Patient Chart · ${patient.patient_code}`;
    content.innerHTML = `
      <section class="clinical-chart-section">
        <h3>${adminClinicalEscape(patient.full_name)}</h3>
        <p>${adminClinicalEscape(patient.age)} years · ${adminClinicalEscape(patient.gender)} · ${adminClinicalEscape(patient.status)} · ${adminClinicalEscape(patient.triage_priority)}</p>
        <p>Chief complaint: ${adminClinicalEscape(patient.chief_complaint)}</p>
        <p>Current bed: ${record.currentBed ? `${adminClinicalEscape(record.currentBed.ward_name)} · ${adminClinicalEscape(record.currentBed.bed_number)} (${adminClinicalEscape(record.currentBed.status)})` : 'None currently assigned'}</p>
      </section>
      <section class="clinical-chart-section"><h3>Vitals history</h3>${vitals}</section>
      <section class="clinical-chart-section"><h3>Consultations</h3>${consultations}</section>
      <section class="clinical-chart-section"><h3>Prescriptions</h3>${prescriptions}</section>
      <section class="clinical-chart-section"><h3>Bed history</h3>${beds}</section>
    `;
    document.getElementById('patientChartModal').hidden = false;
  } catch (error) {
    console.error('[ADMIN_PATIENT_CHART_ERROR]', error);
    const alertBox = document.getElementById('clinicalAdminAlert');
    alertBox.className = 'alert alert-danger';
    alertBox.textContent = error.message || 'Could not load patient chart.';
    alertBox.hidden = false;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  loadAdminClinicalWorkspace();
  document.getElementById('refreshClinicalBtn')?.addEventListener('click', loadAdminClinicalWorkspace);
  document.getElementById('closePatientChart')?.addEventListener('click', () => {
    document.getElementById('patientChartModal').hidden = true;
  });
  document.getElementById('patientChartModal')?.addEventListener('click', event => {
    if (event.target.id === 'patientChartModal') event.currentTarget.hidden = true;
  });
  document.getElementById('adminPatientsBody')?.addEventListener('click', event => {
    const button = event.target.closest('[data-admin-chart]');
    if (button) openAdminPatientChart(button.dataset.adminChart);
  });
});
