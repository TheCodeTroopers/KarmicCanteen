import { useState, useEffect, useMemo } from 'react';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { Search, X, Ban, CheckCircle2, AlertCircle, Users, Mail, IdCard, Building } from 'lucide-react';
import { db } from '../../firebase/config';
import adminApi from '../../utils/adminApi';
import '../SuperAdmin/SuperAdminDashboard.css';

const isUserInactive = (user) => user?.disabled === true || user?.status === 'inactive';

const EmployeeStatusManager = () => {
  const [employees, setEmployees] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [selectedUser, setSelectedUser] = useState(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [notice, setNotice] = useState(null);

  const showNotice = (type, message) => {
    setNotice({ type, message });
    setTimeout(() => setNotice(null), 4500);
  };

  useEffect(() => {
    const q = query(collection(db, 'users'), where('role', 'in', ['employee', 'student']));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          const inactive = data.disabled === true || data.status === 'inactive';
          return {
            id: docSnap.id,
            uid: docSnap.id,
            name: data.name || '',
            email: data.email || '',
            employeeId: data.employeeId || '',
            department: data.department || '',
            role: data.role === 'student' ? 'employee' : (data.role || 'employee'),
            disabled: inactive,
            status: inactive ? 'inactive' : 'active'
          };
        });
        list.sort((a, b) => (a.name || a.email).toLowerCase().localeCompare((b.name || b.email).toLowerCase()));
        setEmployees(list);
        setError(null);
        setLoading(false);
      },
      (err) => {
        console.error('[EmployeeStatusManager] Failed to load employees:', err);
        setError('Unable to load employees. Check your connection or permissions.');
        setLoading(false);
      }
    );
    return () => unsubscribe();
  }, []);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return employees.filter((emp) => {
      const inactive = isUserInactive(emp);
      if (statusFilter === 'Active' && inactive) return false;
      if (statusFilter === 'Inactive' && !inactive) return false;
      if (!q) return true;
      return (
        (emp.name || '').toLowerCase().includes(q) ||
        (emp.email || '').toLowerCase().includes(q) ||
        (emp.employeeId || '').toLowerCase().includes(q) ||
        (emp.department || '').toLowerCase().includes(q)
      );
    });
  }, [employees, searchQuery, statusFilter]);

  const handleConfirmToggle = async () => {
    if (!selectedUser || actionLoading) return;
    const nextDisabled = !isUserInactive(selectedUser);
    const label = selectedUser.name || selectedUser.email || 'Employee';
    setActionLoading(true);
    try {
      await adminApi.setUserStatus({ uid: selectedUser.uid, disabled: nextDisabled });
      showNotice(
        'success',
        nextDisabled
          ? `"${label}" has been blocked and set to inactive.`
          : `"${label}" has been reactivated.`
      );
      setSelectedUser(null);
    } catch (err) {
      showNotice('error', err.message || 'Failed to update employee status.');
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <section className="employee-management-section">
      <div className="employee-toolbar">
        <div className="toolbar-filters">
          <div className="search-input-wrapper">
            <Search size={18} className="search-icon" />
            <input
              type="text"
              className="search-input"
              placeholder="Search by name, email, employee ID, or department..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              disabled={loading || !!error}
              aria-label="Search employees"
            />
            {searchQuery && (
              <button
                type="button"
                className="clear-search-btn"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <div className="department-filter-wrapper">
            <select
              className="dept-filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              disabled={loading || !!error}
              aria-label="Filter by status"
            >
              <option value="All">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
            </select>
          </div>
        </div>
        <div className="header-stats-pill">
          <Users size={16} />
          <span>{employees.length} Employees</span>
        </div>
      </div>

      {notice && (
        <div className={`toast-notice ${notice.type}`} style={{ marginBottom: '12px' }}>
          {notice.type === 'success' ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
          <span>{notice.message}</span>
        </div>
      )}

      {loading && (
        <div className="superadmin-state-container loading-state">
          <div className="spinner"></div>
          <p className="state-title">Loading employees...</p>
        </div>
      )}

      {!loading && error && (
        <div className="superadmin-state-container error-state">
          <div className="state-icon-badge error"><AlertCircle size={32} /></div>
          <h3 className="state-title">Unable to Load Employees</h3>
          <p className="state-subtitle">{error}</p>
        </div>
      )}

      {!loading && !error && filtered.length === 0 && (
        <div className="empty-employee-state">
          <h3 className="empty-title">No employees found</h3>
          <p className="empty-subtitle">Try clearing your search or status filter.</p>
        </div>
      )}

      {!loading && !error && filtered.length > 0 && (
        <div className="employee-table-container">
          <table className="employee-table">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Email</th>
                <th>Employee ID</th>
                <th>Department</th>
                <th>Status</th>
                <th className="th-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((emp) => {
                const inactive = isUserInactive(emp);
                return (
                  <tr key={emp.uid} className={inactive ? 'is-inactive' : ''}>
                    <td className="td-employee">
                      <div className="employee-avatar">
                        {(emp.name || emp.email || 'E').slice(0, 1).toUpperCase()}
                      </div>
                      <div className="employee-name-block">
                        <span className="employee-name">{emp.name || 'Unnamed Employee'}</span>
                        <span className="employee-role-badge">Employee</span>
                      </div>
                    </td>
                    <td className="td-email">
                      <div className="table-cell-icon-text">
                        <Mail size={14} className="cell-icon" />
                        <span>{emp.email || '—'}</span>
                      </div>
                    </td>
                    <td className="td-emp-id">
                      <div className="table-cell-icon-text">
                        <IdCard size={14} className="cell-icon" />
                        <span className="emp-id-badge">{emp.employeeId || 'N/A'}</span>
                      </div>
                    </td>
                    <td className="td-dept">
                      {emp.department ? (
                        <span className="dept-tag">
                          <Building size={12} className="dept-icon" />
                          {emp.department}
                        </span>
                      ) : (
                        <span className="text-muted">General</span>
                      )}
                    </td>
                    <td className="td-status">
                      <span className={`details-status-pill ${inactive ? 'is-inactive' : ''}`}>
                        {inactive ? 'Inactive' : 'Active'}
                      </span>
                    </td>
                    <td className="td-actions">
                      <button
                        type="button"
                        className={`btn-action-status ${inactive ? 'is-activate' : 'is-block'}`}
                        onClick={() => setSelectedUser(emp)}
                        disabled={actionLoading}
                        title={inactive ? `Activate ${emp.name || emp.email}` : `Block ${emp.name || emp.email}`}
                      >
                        {inactive ? <CheckCircle2 size={14} /> : <Ban size={14} />}
                        <span className="btn-action-text">{inactive ? 'Activate' : 'Block'}</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {selectedUser && (() => {
        const inactive = isUserInactive(selectedUser);
        const displayName = selectedUser.name || selectedUser.email || 'this employee';
        return (
          <div className="superadmin-modal-overlay" onClick={() => !actionLoading && setSelectedUser(null)}>
            <div className="superadmin-modal-card delete-dialog-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
              <div className="delete-dialog-header">
                <div
                  className="delete-icon-badge"
                  style={inactive ? { background: 'rgba(5, 150, 105, 0.12)', color: '#059669' } : undefined}
                >
                  {inactive ? <CheckCircle2 size={24} /> : <Ban size={24} />}
                </div>
                <button
                  type="button"
                  className="modal-close-btn"
                  onClick={() => setSelectedUser(null)}
                  disabled={actionLoading}
                  aria-label="Close"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="delete-dialog-body">
                <h2 className="delete-dialog-title">
                  {inactive ? 'Activate Employee?' : 'Block Employee?'}
                </h2>
                <p className="delete-dialog-text">
                  {inactive ? (
                    <>Reactivate <strong>{displayName}</strong> so they can sign in and book meals again?</>
                  ) : (
                    <>Mark <strong>{displayName}</strong> as inactive? They will be signed out and blocked from booking meals until reactivated.</>
                  )}
                </p>
              </div>
              <div className="superadmin-modal-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setSelectedUser(null)}
                  disabled={actionLoading}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={inactive ? 'btn btn-primary' : 'btn btn-danger'}
                  onClick={handleConfirmToggle}
                  disabled={actionLoading}
                >
                  {actionLoading ? 'Updating...' : inactive ? 'Confirm Activate' : 'Confirm Block'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </section>
  );
};

export default EmployeeStatusManager;
