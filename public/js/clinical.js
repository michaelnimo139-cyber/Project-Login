const clinicalApi = async (url, options = {}) => {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  let data;
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (response.status === 401) {
    window.location.href = '/login.html?message=Please log in to continue.';
    throw new Error('Authentication required.');
  }
  if (!response.ok || data.success === false) {
    throw new Error(data.error || `Request failed (${response.status}).`);
  }
  return data;
};

const clinicalEscape = value => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

let clinicalPatients = [];
let clinicalBeds = [];
let selectedClinicalPatient = null;

document.addEventListener('DOMContentLoaded', async () => {
  const role = document.body.dataset.clinicalRole;
  const alertBox = document.getElementById('clinicalAlert');
  const showMessage = (message, type = 'info') => {
    if (!alertBox) return;
    alertBox.textContent = message;
    alertBox.className = `alert alert-${type} clinical-alert`;
    alertBox.hidden = false;
  };
  const withFeedback = async action => {
    try {
      await action();
    } catch (error) {
      console.error('[CLINICAL_WORKFLOW_ERROR]', error);
      showMessage(error.message || 'The clinical request could not be completed.', 'danger');
    }
  };

  try {
    const me = await clinicalApi('/api/auth/me');
    if (me.user.role !== role) {
      window.location.href = '/unauthorized.html';
      return;
    }
    document.getElementById('clinicalUserName').textContent = me.user.username;
  } catch (error) {
    console.error('[CLINICAL_SESSION_ERROR]', error);
    return;
  }

  document.getElementById('clinicalLogout')?.addEventListener('click', async () => {
    try {
      await clinicalApi('/api/auth/logout', { method: 'POST' });
    } finally {
      window.location.href = '/login.html?message=You have been logged out.';
    }
  });

  document.querySelectorAll('[data-workspace-tab]').forEach(button => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-workspace-tab]').forEach(tab => {
        tab.setAttribute('aria-selected', String(tab === button));
      });
      document.querySelectorAll('[data-workspace-panel]').forEach(panel => {
        panel.hidden = panel.dataset.workspacePanel !== button.dataset.workspaceTab;
      });
    });
  });

  document.getElementById('clinicalRefresh')?.addEventListener('click', () => withFeedback(loadWorkspace));
  document.getElementById('closePatientChart')?.addEventListener('click', closePatientChart);
  document.getElementById('patientChartModal')?.addEventListener('click', event => {
    if (event.target.id === 'patientChartModal') closePatientChart();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closePatientChart();
  });
  document.addEventListener('click', event => {
    const chartButton = event.target.closest('[data-open-chart]');
    if (chartButton) withFeedback(() => showPatientChart(chartButton.dataset.openChart));

    const selectButton = event.target.closest('[data-select-patient]');
    if (selectButton) {
      selectedClinicalPatient = clinicalPatients.find(patient => String(patient.id) === selectButton.dataset.selectPatient);
      if (selectedClinicalPatient) {
        const label = document.getElementById('selectedPatientLabel');
        if (label) label.textContent = `${selectedClinicalPatient.patient_code} — ${selectedClinicalPatient.full_name}`;
        document.querySelector('[data-workspace-tab="consultation"]')?.click();
      }
    }

    const administerButton = event.target.closest('[data-administer-prescription]');
    if (administerButton) {
      withFeedback(async () => {
        await clinicalApi(`/hospital/prescriptions/${administerButton.dataset.administerPrescription}/administer`, {
          method: 'PATCH'
        });
        showMessage('Medication administration recorded.', 'success');
        await loadWorkspace();
      });
    }
  });

  const registrationForm = document.getElementById('patientRegistrationForm');
  registrationForm?.addEventListener('submit', event => {
    event.preventDefault();
    withFeedback(async () => {
      const data = await clinicalApi('/hospital/patients', {
        method: 'POST',
        body: JSON.stringify({
          fullName: document.getElementById('patientFullName').value,
          age: document.getElementById('patientAge').value,
          gender: document.getElementById('patientGender').value,
          phone: document.getElementById('patientPhone').value,
          emergencyContact: document.getElementById('patientEmergencyContact').value,
          insuranceId: document.getElementById('patientInsurance').value,
          chiefComplaint: document.getElementById('patientComplaint').value
        })
      });
      registrationForm.reset();
      showMessage(`Patient registered. ID: ${data.patientCode}`, 'success');
      await loadWorkspace();
    });
  });

  const triageForm = document.getElementById('triageForm');
  triageForm?.addEventListener('submit', event => {
    event.preventDefault();
    withFeedback(async () => {
      const patientId = document.getElementById('triagePatient').value;
      await clinicalApi(`/hospital/patients/${patientId}/vitals`, {
        method: 'POST',
        body: JSON.stringify({
          bloodPressure: document.getElementById('vitalBloodPressure').value,
          heartRate: document.getElementById('vitalHeartRate').value,
          temperature: document.getElementById('vitalTemperature').value,
          spo2: document.getElementById('vitalSpo2').value,
          weight: document.getElementById('vitalWeight').value,
          triagePriority: document.getElementById('triagePriority').value,
          notes: document.getElementById('vitalNotes').value
        })
      });
      triageForm.reset();
      showMessage('Vitals saved and patient added to the doctor queue.', 'success');
      await loadWorkspace();
    });
  });

  const bedForm = document.getElementById('bedAssignmentForm');
  bedForm?.addEventListener('submit', event => {
    event.preventDefault();
    withFeedback(async () => {
      const bedId = document.getElementById('nurseBedSelect').value;
      const patientId = document.getElementById('bedPatient').value;
      await clinicalApi(`/hospital/beds/${bedId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ patientId })
      });
      showMessage('Bed assignment saved.', 'success');
      await loadWorkspace();
    });
  });

  const consultationForm = document.getElementById('consultationForm');
  consultationForm?.addEventListener('submit', event => {
    event.preventDefault();
    withFeedback(async () => {
      if (!selectedClinicalPatient) throw new Error('Select a patient from the queue first.');
      await clinicalApi(`/hospital/patients/${selectedClinicalPatient.id}/consultations`, {
        method: 'POST',
        body: JSON.stringify({
          symptoms: document.getElementById('consultSymptoms').value,
          diagnosis: document.getElementById('consultDiagnosis').value,
          treatmentPlan: document.getElementById('consultPlan').value,
          labOrders: document.getElementById('consultLabs').value
        })
      });
      consultationForm.reset();
      showMessage('Consultation saved to the patient chart.', 'success');
      await loadWorkspace();
    });
  });

  const prescriptionForm = document.getElementById('prescriptionForm');
  prescriptionForm?.addEventListener('submit', event => {
    event.preventDefault();
    withFeedback(async () => {
      if (!selectedClinicalPatient) throw new Error('Select a patient from the queue first.');
      await clinicalApi(`/hospital/patients/${selectedClinicalPatient.id}/prescriptions`, {
        method: 'POST',
        body: JSON.stringify({
          medicationName: document.getElementById('medicationName').value,
          dosage: document.getElementById('medicationDosage').value,
          frequency: document.getElementById('medicationFrequency').value,
          duration: document.getElementById('medicationDuration').value
        })
      });
      prescriptionForm.reset();
      showMessage('Prescription added to the nursing medication queue.', 'success');
      await loadWorkspace();
    });
  });

  const admissionForm = document.getElementById('admissionForm');
  admissionForm?.addEventListener('submit', event => {
    event.preventDefault();
    withFeedback(async () => {
      if (!selectedClinicalPatient) throw new Error('Select a patient from the queue first.');
      await clinicalApi(`/hospital/patients/${selectedClinicalPatient.id}/admit`, {
        method: 'POST',
        body: JSON.stringify({ bedId: document.getElementById('admissionBed').value })
      });
      showMessage('Patient admitted and bed reserved.', 'success');
      await loadWorkspace();
    });
  });

  document.getElementById('dischargePatientBtn')?.addEventListener('click', () => withFeedback(async () => {
    if (!selectedClinicalPatient) throw new Error('Select a patient from the queue first.');
    await clinicalApi(`/hospital/patients/${selectedClinicalPatient.id}/discharge`, { method: 'POST' });
    selectedClinicalPatient = null;
    document.getElementById('selectedPatientLabel').textContent = 'Choose a patient from the queue';
    document.getElementById('dischargePatientBtn').disabled = true;
    showMessage('Patient discharged and bed released.', 'success');
    await loadWorkspace();
  }));

  async function loadWorkspace() {
    const [statsData, bedsData] = await Promise.all([
      clinicalApi('/hospital/stats'),
      clinicalApi('/hospital/beds')
    ]);
    clinicalBeds = bedsData.beds;
    renderStats(statsData.stats);
    renderBeds();
    renderBedOptions();

    if (role === 'doctor') {
      const queueData = await clinicalApi('/hospital/queue');
      clinicalPatients = queueData.queue;
      renderDoctorQueue();
      document.getElementById('dischargePatientBtn').disabled = !selectedClinicalPatient;
    } else {
      const patientsData = await clinicalApi('/hospital/patients');
      clinicalPatients = patientsData.patients;
      renderNursePatients();
      renderPatientOptions('triagePatient', patient => patient.status === 'waiting_triage' || patient.status === 'waiting_doctor');
      renderPatientOptions('bedPatient', patient => patient.status !== 'discharged');
      await renderPendingMedications();
    }
  }

  function renderStats(stats) {
    const values = {
      statWaitingTriage: stats.waiting_triage,
      statWaitingDoctor: stats.waiting_doctor,
      statEmergencies: stats.emergencies,
      statAdmitted: stats.admitted,
      statAvailableBeds: stats.available,
      statPendingPrescriptions: stats.pending_prescriptions
    };
    Object.entries(values).forEach(([id, value]) => {
      const element = document.getElementById(id);
      if (element && value !== undefined) element.textContent = value ?? 0;
    });
  }

  function renderBeds() {
    const board = document.getElementById('nurseBedBoard');
    if (!board) return;
    board.innerHTML = clinicalBeds.map(bed => `
      <article class="clinical-card">
        <div class="clinical-card-header">
          <strong>${clinicalEscape(bed.ward_name)} · ${clinicalEscape(bed.bed_number)}</strong>
          <span class="clinical-priority ${bed.status === 'occupied' ? 'priority-emergency' : 'priority-routine'}">${clinicalEscape(bed.status)}</span>
        </div>
        <p>${bed.full_name ? `${clinicalEscape(bed.patient_code)} — ${clinicalEscape(bed.full_name)}` : 'No patient assigned'}</p>
      </article>
    `).join('') || '<p class="clinical-empty">No beds configured.</p>';
  }

  function renderBedOptions() {
    const options = clinicalBeds
      .filter(bed => bed.status === 'available' || (selectedClinicalPatient && Number(bed.patient_id) === Number(selectedClinicalPatient.id)))
      .map(bed => `<option value="${bed.id}">${clinicalEscape(bed.ward_name)} · ${clinicalEscape(bed.bed_number)}${bed.status === 'occupied' ? ' (current)' : ''}</option>`)
      .join('');
    ['nurseBedSelect', 'admissionBed'].forEach(id => {
      const select = document.getElementById(id);
      if (select) select.innerHTML = `<option value="">Select an available bed</option>${options}`;
    });
  }

  function renderPatientOptions(selectId, predicate) {
    const select = document.getElementById(selectId);
    if (!select) return;
    const options = clinicalPatients.filter(predicate).map(patient => (
      `<option value="${patient.id}">${clinicalEscape(patient.patient_code)} — ${clinicalEscape(patient.full_name)} (${clinicalEscape(patient.status)})</option>`
    )).join('');
    select.innerHTML = `<option value="">Select patient</option>${options}`;
  }

  function renderNursePatients() {
    const list = document.getElementById('nursePatientList');
    if (!list) return;
    list.innerHTML = clinicalPatients.map(patient => `
      <article class="clinical-card">
        <div class="clinical-card-header">
          <strong>${clinicalEscape(patient.patient_code)} · ${clinicalEscape(patient.full_name)}</strong>
          <span class="clinical-priority priority-${clinicalEscape(patient.triage_priority)}">${clinicalEscape(patient.triage_priority)}</span>
        </div>
        <p>${clinicalEscape(patient.chief_complaint)} · ${clinicalEscape(patient.status)}</p>
        <div class="clinical-row-actions">
          <span>${clinicalEscape(patient.age)} yrs · ${clinicalEscape(patient.gender)}</span>
          <button type="button" class="btn btn-outline btn-sm" data-open-chart="${patient.id}">Patient chart</button>
        </div>
      </article>
    `).join('') || '<p class="clinical-empty">No active patients.</p>';
  }

  function renderDoctorQueue() {
    const queue = document.getElementById('doctorQueue');
    if (!queue) return;
    queue.innerHTML = clinicalPatients.map(patient => `
      <article class="clinical-card">
        <div class="clinical-card-header">
          <strong>${clinicalEscape(patient.patient_code)} · ${clinicalEscape(patient.full_name)}</strong>
          <span class="clinical-priority priority-${clinicalEscape(patient.triage_priority)}">${clinicalEscape(patient.triage_priority)}</span>
        </div>
        <p>${clinicalEscape(patient.chief_complaint)} · ${clinicalEscape(patient.status)} · ${clinicalEscape(patient.age)} yrs</p>
        <p>Latest vitals: BP ${clinicalEscape(patient.blood_pressure || '—')}, HR ${clinicalEscape(patient.heart_rate ?? '—')}, Temp ${clinicalEscape(patient.temperature ?? '—')}°C, SpO₂ ${clinicalEscape(patient.spo2 ?? '—')}%</p>
        <div class="clinical-row-actions">
          <span>${patient.assigned_doctor ? `Dr. ${clinicalEscape(patient.assigned_doctor)}` : 'Unassigned'}</span>
          <div class="clinical-row-actions">
            <button type="button" class="btn btn-primary btn-sm" data-select-patient="${patient.id}">Select for encounter</button>
            <button type="button" class="btn btn-outline btn-sm" data-open-chart="${patient.id}">Patient chart</button>
          </div>
        </div>
      </article>
    `).join('') || '<p class="clinical-empty">No patients are waiting for a consultation.</p>';
  }

  async function renderPendingMedications() {
    const list = document.getElementById('pendingMedicationList');
    if (!list) return;
    const data = await clinicalApi('/hospital/prescriptions/pending');
    list.innerHTML = data.prescriptions.map(prescription => `
      <article class="clinical-card">
        <div class="clinical-card-header">
          <strong>${clinicalEscape(prescription.medication_name)} · ${clinicalEscape(prescription.dosage)}</strong>
          <span>${clinicalEscape(prescription.patient_code)}</span>
        </div>
        <p>${clinicalEscape(prescription.full_name)} · ${clinicalEscape(prescription.frequency)} · ${clinicalEscape(prescription.duration)}</p>
        <button type="button" class="btn btn-primary btn-sm" data-administer-prescription="${prescription.id}">Mark administered</button>
      </article>
    `).join('') || '<p class="clinical-empty">No pending medication administrations.</p>';
  }

  async function showPatientChart(patientId) {
    const data = await clinicalApi(`/hospital/patients/${patientId}/record`);
    const { record } = data;
    document.getElementById('patientChartTitle').textContent = `Patient Chart · ${record.patient.patient_code}`;
    document.getElementById('patientChartContent').innerHTML = renderChart(record);
    document.getElementById('patientChartModal').hidden = false;
  }

  function renderChart(record) {
    const patient = record.patient;
    const vitals = record.vitals.map(vital => `
      <p><strong>${clinicalEscape(new Date(vital.recorded_at).toLocaleString())}</strong> · BP ${clinicalEscape(vital.blood_pressure || '—')} · HR ${clinicalEscape(vital.heart_rate ?? '—')} · Temp ${clinicalEscape(vital.temperature ?? '—')}°C · SpO₂ ${clinicalEscape(vital.spo2 ?? '—')}% · Weight ${clinicalEscape(vital.weight ?? '—')} kg · ${clinicalEscape(vital.notes || '')}</p>
    `).join('') || '<p class="clinical-empty">No vitals recorded.</p>';
    const consultations = record.consultations.map(item => `
      <article class="clinical-card"><strong>${clinicalEscape(item.diagnosis)} · ${clinicalEscape(new Date(item.created_at).toLocaleString())}</strong>
      <p>Dr. ${clinicalEscape(item.doctor_name)} · ${clinicalEscape(item.symptoms)}</p>
      <p>Plan: ${clinicalEscape(item.treatment_plan)}</p><p>Lab orders: ${clinicalEscape(item.lab_orders || 'None')}</p></article>
    `).join('') || '<p class="clinical-empty">No consultations recorded.</p>';
    const prescriptions = record.prescriptions.map(item => `
      <p><strong>${clinicalEscape(item.medication_name)}</strong> · ${clinicalEscape(item.dosage)} · ${clinicalEscape(item.frequency)} · ${clinicalEscape(item.duration)} · ${clinicalEscape(item.status)}
      ${item.administered_at ? ` · Given ${clinicalEscape(new Date(item.administered_at).toLocaleString())}` : ''}</p>
    `).join('') || '<p class="clinical-empty">No prescriptions recorded.</p>';
    const bedHistory = record.bedHistory.map(item => `
      <p>${clinicalEscape(item.ward_name)} · ${clinicalEscape(item.bed_number)} · Assigned ${clinicalEscape(new Date(item.assigned_at).toLocaleString())}${item.released_at ? ` · Released ${clinicalEscape(new Date(item.released_at).toLocaleString())}` : ' · Current stay'}</p>
    `).join('') || '<p class="clinical-empty">No bed assignments recorded.</p>';

    return `
      <section class="clinical-chart-section">
        <h3>${clinicalEscape(patient.full_name)}</h3>
        <p>${clinicalEscape(patient.age)} years · ${clinicalEscape(patient.gender)} · Status: ${clinicalEscape(patient.status)} · Priority: ${clinicalEscape(patient.triage_priority)}</p>
        <p>Complaint: ${clinicalEscape(patient.chief_complaint)} · Phone: ${clinicalEscape(patient.phone || '—')} · Emergency contact: ${clinicalEscape(patient.emergency_contact || '—')}</p>
        <p>Insurance: ${clinicalEscape(patient.insurance_id || '—')} · Assigned doctor: ${clinicalEscape(patient.assigned_doctor || 'Unassigned')}</p>
        <p>Current bed: ${record.currentBed ? `${clinicalEscape(record.currentBed.ward_name)} · ${clinicalEscape(record.currentBed.bed_number)} (${clinicalEscape(record.currentBed.status)})` : 'None currently assigned'}</p>
      </section>
      <section class="clinical-chart-section"><h3>Vitals history</h3>${vitals}</section>
      <section class="clinical-chart-section"><h3>Consultations & treatment</h3>${consultations}</section>
      <section class="clinical-chart-section"><h3>Prescriptions</h3>${prescriptions}</section>
      <section class="clinical-chart-section"><h3>Bed history</h3>${bedHistory}</section>
    `;
  }

  function closePatientChart() {
    const modal = document.getElementById('patientChartModal');
    if (modal) modal.hidden = true;
  }

  await withFeedback(loadWorkspace);
});
