/**
 * Administrator Dashboard Controller
 * Manages user accounts, role-based authorization changes, and security audit log monitoring.
 */

document.addEventListener('DOMContentLoaded', () => {
  loadAdminDashboard();

  // Backup button handler
  const backupBtn = document.getElementById('backupBtn');
  if (backupBtn) {
    backupBtn.addEventListener('click', async () => {
      backupBtn.textContent = 'Generating Snapshot...';
      backupBtn.disabled = true;
      try {
        const res = await fetch('/hospital/admin/backup', { method: 'POST' });
        const data = await res.json();
        if (!res.ok || !data.success || !data.snapshot) {
          throw new Error(data.error || data.message || 'The server could not create a backup snapshot.');
        }

        const backupDate = data.snapshot.exportedAt.slice(0, 10);
        const blob = new Blob([JSON.stringify(data.snapshot, null, 2)], { type: 'application/json' });
        const downloadUrl = URL.createObjectURL(blob);
        const downloadLink = document.createElement('a');
        downloadLink.href = downloadUrl;
        downloadLink.download = `hms-backup-${backupDate}.json`;
        document.body.appendChild(downloadLink);
        downloadLink.click();
        downloadLink.remove();
        setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);

        showAdminAlert('Database backup downloaded successfully.', 'success');
      } catch (err) {
        console.error('[ADMIN_BACKUP_ERROR]', err);
        showAdminAlert(`Backup failed: ${err.message || 'Server error during backup request.'}`, 'danger');
      } finally {
        backupBtn.textContent = '📥 Trigger Database Backup Snapshot';
        backupBtn.disabled = false;
      }
    });
  }
  // Refresh button
  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      loadAdminDashboard();
      showAdminAlert('Dashboard data refreshed.', 'info');
    });
  }

  // Add User Modal
  const addUserBtn = document.getElementById('addUserBtn');
  const addUserModal = document.getElementById('addUserModal');
  const closeModalBtn = document.getElementById('closeModalBtn');
  const addUserForm = document.getElementById('addUserForm');

  if (addUserBtn) {
    addUserBtn.addEventListener('click', () => addUserModal.style.display = 'block');
  }
  if (closeModalBtn) {
    closeModalBtn.addEventListener('click', () => addUserModal.style.display = 'none');
  }
  if (addUserForm) {
    addUserForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = document.getElementById('newUsername').value;
        const email = document.getElementById('newEmail').value;
        const password = document.getElementById('newPassword').value;
        const role = document.getElementById('newRole').value;

        try {
            const response = await fetch('/hospital/api/admin/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, email, password, role })
            });
            const data = await response.json();
            if(data.success) {
                showAdminAlert(data.message, 'success');
                addUserModal.style.display = 'none';
                addUserForm.reset();
                loadAdminDashboard();
            } else {
                showAdminAlert(data.error, 'danger');
            }
        } catch(err) {
            console.error('[ADD_USER_FRONTEND_ERROR]', err);
            showAdminAlert('Error provisioning user.', 'danger');
        }
    });
  }

  // Logout button
  const adminLogoutBtn = document.getElementById('adminLogoutBtn');
  if (adminLogoutBtn) {
    adminLogoutBtn.addEventListener('click', async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST' });
      } catch (err) {
        console.error('Logout error:', err);
      } finally {
        window.location.href = '/login.html?message=Logged out successfully.';
      }
    });
  }
});

function showAdminAlert(message, type = 'info') {
  const alertBox = document.getElementById('adminAlert');
  if (!alertBox) return;

  alertBox.className = `alert alert-${type}`;
  alertBox.textContent = message;
  alertBox.style.display = 'block';
  setTimeout(() => {
    alertBox.style.display = 'none';
  }, 4000);
}

async function loadAdminDashboard() {
  try {
    const response = await fetch('/api/admin/overview');
    if (!response.ok) {
      if (response.status === 401) {
        window.location.href = '/login.html?message=Please log in to continue.';
        return;
      }
      if (response.status === 403) {
        window.location.href = '/unauthorized.html';
        return;
      }
      throw new Error('Failed to load admin overview');
    }

    const data = await response.json();
    const { metrics, users, auditLogs } = data;

    // Set navbar admin name
    const meRes = await fetch('/api/auth/me');
    if (meRes.ok) {
      const meData = await meRes.json();
      document.getElementById('navAdminUsername').textContent = meData.user.username;
    }

    // Populate Metrics
    document.getElementById('statTotalUsers').textContent = metrics.totalUsers;
    document.getElementById('statActiveSessions').textContent = metrics.activeSessions;
    document.getElementById('statAdminCount').textContent = metrics.adminCount;
    document.getElementById('statSecurityAlerts').textContent = metrics.securityAlerts;

    // Populate Users Table
    renderUsersTable(users);

    // Populate Security Audit Logs Table
    renderAuditLogsTable(auditLogs);
  } catch (err) {
    console.error('Admin overview loading error:', err);
    showAdminAlert('Error communicating with administration backend.', 'danger');
  }
}

function renderUsersTable(users) {
  const tbody = document.getElementById('usersTableBody');
  if (!users || users.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: #94a3b8;">No registered users found.</td></tr>';
    return;
  }

  tbody.innerHTML = users.map(user => {
    const isPatientRole = user.role === 'patient';
    const isActive = user.status === 'active';

    return `
      <tr>
        <td style="font-family: monospace; color: #94a3b8;">#${user.id}</td>
        <td><strong>${escapeHtml(user.username)}</strong></td>
        <td style="color: #cbd5e1;">${escapeHtml(user.email)}</td>
        <td>
          <span class="status-tag ${user.role === 'admin' ? 'status-failure' : 'status-active'}">
            ${user.role.toUpperCase()}
          </span>
        </td>
        <td>
          <span class="status-tag ${isActive ? 'status-active' : 'status-failure'}">
            ${user.status.toUpperCase()}
          </span>
        </td>
        <td style="font-size: 0.8rem; color: #94a3b8;">${new Date(user.created_at).toLocaleDateString()}</td>
        <td style="font-size: 0.8rem; color: #94a3b8;">${user.last_login ? new Date(user.last_login).toLocaleTimeString() : 'Never'}</td>
        <td>
          <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
            ${user.role !== 'admin' ? `
            <button 
              class="btn-sm btn-danger" 
              style="background-color: #ef4444;"
              onclick="deleteAndArchiveUser(${user.id})"
              title="Archive to secondary database and delete"
            >
              Delete & Archive
            </button>` : '<span style="color: #64748b; font-size: 0.8rem;">Protected Admin</span>'}
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function renderAuditLogsTable(logs) {
  const tbody = document.getElementById('auditLogsTableBody');
  if (!logs || logs.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: #94a3b8;">No audit events recorded.</td></tr>';
    return;
  }

  tbody.innerHTML = logs.map(log => {
    const isFail = log.status === 'FAILURE';
    return `
      <tr>
        <td style="font-family: monospace; font-size: 0.8rem; color: #94a3b8;">${new Date(log.timestamp).toLocaleString()}</td>
        <td><strong>${escapeHtml(log.event_type)}</strong></td>
        <td><span style="font-family: monospace; color: #38bdf8;">${escapeHtml(log.username || 'System')}</span></td>
        <td>
          <span class="status-tag ${isFail ? 'status-failure' : 'status-success'}">
            ${log.status}
          </span>
        </td>
        <td style="font-family: monospace; font-size: 0.8rem;">${log.ip_address || '127.0.0.1'}</td>
        <td style="color: #cbd5e1; font-size: 0.825rem;">${escapeHtml(log.details)}</td>
      </tr>
    `;
  }).join('');
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
async function deleteAndArchiveUser(userId) {
  if (!confirm('Are you sure you want to delete this user? They will be securely migrated to the secondary deleted_users database.')) return;
  try {
    const response = await fetch(`/hospital/admin/users/delete/${userId}`, { method: 'POST' });
    const data = await response.json();
    if (response.ok && data.success) {
      showAdminAlert(data.message, 'success');
      loadAdminDashboard();
    } else {
      showAdminAlert(data.error || 'Failed to archive and delete user.', 'danger');
    }
  } catch (err) {
    showAdminAlert('Network error during user deletion.', 'danger');
  }
}