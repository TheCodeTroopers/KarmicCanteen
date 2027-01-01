// src/components/SuperAdmin/SuperAdminDashboard.jsx
import { useState, useEffect, useMemo, useRef } from 'react';
import {
  Users,
  Search,
  UserPlus,
  ShieldCheck,
  X,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  LayoutDashboard,
  UserRound,
  Shield,
  Trash2,
  Upload,
  ClipboardList,
  Eye,
  EyeOff,
  Ban,
} from 'lucide-react';
import {
  collection,
  query,
  where,
  onSnapshot
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import adminApi, { listUsers } from '../../utils/adminApi';
import { apiEnabled } from '../../utils/api';
import { pollApi } from '../../utils/pollApi';
import { DEPARTMENTS } from './departments';
import EmployeeTable from './EmployeeTable';
import AddEmployeeModal from './AddEmployeeModal';
import EditEmployeeModal from './EditEmployeeModal';
import DeleteEmployeeModal from './DeleteEmployeeModal';
import EmployeeDetailsModal from './EmployeeDetailsModal';
import BulkUploadModal from './BulkUploadModal';
import './SuperAdminDashboard.css';
import MealParticipationReport from '../Shared/MealParticipationReport';

const SuperAdminDashboard = () => {
  // Real Firestore employees state
  const [employees, setEmployees] = useState([]);
  const [allUsers, setAllUsers] = useState([]);
  const [activeView, setActiveView] = useState('overview');
  const [adminForm, setAdminForm] = useState({ name: '', email: '', password: '' });
  const [showAdminForm, setShowAdminForm] = useState(false);
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [adminToRemove, setAdminToRemove] = useState(null);
  const [userToToggleStatus, setUserToToggleStatus] = useState(null);
  const [selectedStatus, setSelectedStatus] = useState('All');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Live user directory powers dashboard counts and Admin Management.
  const [actionLoading, setActionLoading] = useState(false);
  const directory = useRef(null);
  useEffect(() => {
    if (apiEnabled('USERS')) {
      const poll = pollApi({
        interval: 30000,
        read: listUsers,
        onData(rows) {
          const staff = rows.filter(row => ['employee', 'student'].includes(row.role));
          staff.sort((a, b) => (a.name || a.email).toLowerCase().localeCompare((b.name || b.email).toLowerCase()));
          setAllUsers(rows);
          setEmployees(staff);
          setError(null);
          setLoading(false);
        },
        onError(err) {
          setError(err.message);
          setLoading(false);
        }
      });
      directory.current = poll;
      return poll.stop;
    }
    const unsubscribe = onSnapshot(
      collection(db, 'users'),
      (snapshot) => {
        setAllUsers(snapshot.docs.map((docSnap) => ({ id: docSnap.id, uid: docSnap.id, ...docSnap.data() })));
      },
      (err) => {
        console.error('Unable to load user directory:', err);
        showNotice('error', 'Unable to load user statistics. Check Firestore permissions.');
      }
    );
    return () => unsubscribe();
  }, []);

  // On phones the menu is a sideways-scrolling row; keep the selected tab visible.
  useEffect(() => {
    document
      .querySelector('.super-admin-nav-item.active')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeView]);

  const admins = useMemo(() => allUsers.filter((user) => user.role === 'admin'), [allUsers]);
  const totalEmployees = allUsers.filter((user) => ['employee', 'student'].includes(user.role)).length;
  const totalAdmins = admins.length;
  const totalRegisteredUsers = allUsers.length;

  const handleCreateAdmin = async (event) => {
    event.preventDefault();
    if (actionLoading) return;
    const name = adminForm.name.trim();
    const email = adminForm.email.trim().toLowerCase();
    if (!name || !email || adminForm.password.length < 6) {
      showNotice('error', 'Enter a name, valid email, and password of at least 6 characters.');
      return;
    }
    if (allUsers.some((user) => (user.email || '').toLowerCase() === email)) {
      showNotice('error', 'An account with this email already exists.');
      return;
    }
    setActionLoading(true);
    try {
      await adminApi.createUser({ name, email, password: adminForm.password, role: 'admin' });
      directory.current?.refresh();
      setAdminForm({ name: '', email: '', password: '' });
      setShowAdminForm(false);
      showNotice('success', `Admin account for ${name} created successfully.`);
    } catch (err) {
      showNotice('error', err.message || 'Failed to create admin account.');
    } finally {
      setActionLoading(false);
    }
  };

  const isUserInactive = (user) => user?.disabled === true || user?.status === 'inactive';

  const handleConfirmToggleStatus = async () => {
    if (!userToToggleStatus || actionLoading) return;
    const nextDisabled = !isUserInactive(userToToggleStatus);
    const label = userToToggleStatus.name || userToToggleStatus.email || 'Account';
    setActionLoading(true);
    try {
      await adminApi.setUserStatus({ uid: userToToggleStatus.uid || userToToggleStatus.id, disabled: nextDisabled });
      directory.current?.refresh();
      showNotice(
        'success',
        nextDisabled
          ? `"${label}" has been blocked and set to inactive.`
          : `"${label}" has been reactivated.`
      );
      setUserToToggleStatus(null);
    } catch (err) {
      showNotice('error', err.message || 'Failed to update account status.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleRemoveAdmin = async () => {
    if (!adminToRemove || actionLoading) return;
    setActionLoading(true);
    try {
      await adminApi.deleteUser({ uid: adminToRemove.uid });
      directory.current?.refresh();
      showNotice('success', `Admin ${adminToRemove ? (adminToRemove.name || adminToRemove.email) : ''} removed successfully.`);
      setAdminToRemove(null);
    } catch (err) {
      showNotice('error', err.message || 'Failed to remove admin.');
    } finally {
      setActionLoading(false);
    }
  };

  // Search and department filter
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDepartment, setSelectedDepartment] = useState('All');

  // Modals state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [employeeToEdit, setEmployeeToEdit] = useState(null);
  const [employeeToDelete, setEmployeeToDelete] = useState(null);
  const [selectedEmployee, setSelectedEmployee] = useState(null);
  // User feedback notice
  const [notice, setNotice] = useState(null);

  const showNotice = (type, message) => {
    setNotice({ type, message });
    setTimeout(() => {
      setNotice(null);
    }, 4500);
  };

  // 1. Fetch real employees from Firestore `users` collection where role == 'employee'
  useEffect(() => {
    if (apiEnabled('USERS')) return;
    setLoading(true);
    setError(null);

    // Query for employees (and handle potential legacy 'student' role if present)
    const usersRef = collection(db, 'users');
    const employeesQuery = query(usersRef, where('role', 'in', ['employee', 'student']));

    const unsubscribe = onSnapshot(
      employeesQuery,
      (snapshot) => {
        const fetched = snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          return {
            id: docSnap.id,
            uid: docSnap.id,
            email: data.email || '',
            name: data.name || '',
            employeeId: data.employeeId || '',
            department: data.department || '',
            role: data.role || 'employee',
            disabled: data.disabled === true || data.status === 'inactive',
            status: data.disabled === true || data.status === 'inactive' ? 'inactive' : 'active',
            createdAt: data.createdAt || null,
            createdBy: data.createdBy || null
          };
        });

        // Sort alphabetically by name (or email if name is empty)
        fetched.sort((a, b) => {
          const nameA = (a.name || a.email).toLowerCase();
          const nameB = (b.name || b.email).toLowerCase();
          return nameA.localeCompare(nameB);
        });

        setEmployees(fetched);
        setLoading(false);
      },
      (err) => {
        console.error('Error fetching employees from Firestore:', err);
        setError('Failed to load employees from Firestore. Please check your connection or permissions.');
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, []);

  // Update selectedEmployee if real-time snapshot changes it
  useEffect(() => {
    if (selectedEmployee) {
      const updated = employees.find((e) => e.id === selectedEmployee.id);
      if (updated) {
        setSelectedEmployee(updated);
      }
    }
  }, [employees, selectedEmployee]);

  // 3. Search across actual name, email, employeeId, and filter by department
  const filteredEmployees = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    return employees.filter((emp) => {
      // Department filter
      if (selectedDepartment !== 'All' && emp.department !== selectedDepartment) {
        return false;
      }

      // Status filter
      const inactive = isUserInactive(emp);
      if (selectedStatus === 'Active' && inactive) return false;
      if (selectedStatus === 'Inactive' && !inactive) return false;

      if (!query) return true;

      const name = (emp.name || '').toLowerCase();
      const email = (emp.email || '').toLowerCase();
      const employeeId = (emp.employeeId || '').toLowerCase();
      const department = (emp.department || '').toLowerCase();

      return (
        name.includes(query) ||
        email.includes(query) ||
        employeeId.includes(query) ||
        department.includes(query)
      );
    });
  }, [employees, searchQuery, selectedDepartment, selectedStatus]);

  // 6. Add Employee via adminApi (compatible with ₹0 Spark dev server & Vercel serverless)
  const handleAddEmployee = async (formData) => {
    if (actionLoading) return;
    setActionLoading(true);
    try {
      await adminApi.createUser({
        email: formData.email,
        password: formData.password,
        role: formData.role || 'employee',
        name: formData.name || '',
        employeeId: formData.employeeId || '',
        department: formData.department || ''
      });
      directory.current?.refresh();

      showNotice('success', `Employee "${formData.name || formData.email}" successfully created!`);
      setIsAddModalOpen(false);
    } catch (err) {
      console.error('Failed to create employee account:', err);
      const errorMsg = err.message || 'Failed to create employee account.';
      showNotice('error', errorMsg);
    } finally {
      setActionLoading(false);
    }
  };

  // 6. Bulk Insert Employees via adminApi.bulkCreateUsers
  const handleBulkInsert = async (records) => {
    setActionLoading(true);
    try {
      const summary = await adminApi.bulkCreateUsers(records);
      directory.current?.refresh();
      if (summary.succeeded > 0) {
        showNotice(
          'success',
          `Bulk insertion complete: ${summary.succeeded} employee account${summary.succeeded !== 1 ? 's' : ''} created.`
        );
      } else {
        showNotice('error', 'Bulk insertion finished with 0 accounts created.');
      }
      return summary;
    } catch (err) {
      console.error('Failed bulk insertion:', err);
      const errorMsg = err.message || 'Failed to complete bulk insertion.';
      showNotice('error', errorMsg);
      return {
        succeeded: 0,
        failed: records.length,
        details: records.map((r) => ({
          name: r.name,
          email: r.email,
          success: false,
          message: errorMsg
        }))
      };
    } finally {
      setActionLoading(false);
    }
  };

  // 6. Edit Employee via adminApi.updateUser
  const handleSaveEditEmployee = async (formData) => {
    if (actionLoading) return;
    setActionLoading(true);
    try {
      await adminApi.updateUser({
        uid: formData.uid,
        name: formData.name,
        email: formData.email,
        employeeId: formData.employeeId,
        department: formData.department
      });
      directory.current?.refresh();

      showNotice('success', `Employee "${formData.name || formData.email}" updated successfully!`);
      setEmployeeToEdit(null);

      // If edited employee was currently selected in details modal, update details view immediately
      if (selectedEmployee && (selectedEmployee.id === formData.uid || selectedEmployee.uid === formData.uid)) {
        setSelectedEmployee((prev) => ({
          ...prev,
          name: formData.name,
          email: formData.email,
          employeeId: formData.employeeId,
          department: formData.department
        }));
      }
    } catch (err) {
      console.error('Failed to update employee account:', err);
      const errorMsg = err.message || 'Failed to update employee account.';
      showNotice('error', errorMsg);
    } finally {
      setActionLoading(false);
    }
  };

  // 6. Remove Employee via adminApi (safely preserves historical meals & working modes)
  const handleConfirmDelete = async (id) => {
    if (actionLoading) return;
    setActionLoading(true);
    const target = employees.find((e) => e.id === id);
    try {
      await adminApi.deleteUser({ uid: id });
      directory.current?.refresh();

      if (selectedEmployee?.id === id) {
        setSelectedEmployee(null);
      }
      setEmployeeToDelete(null);
      showNotice('success', `Employee "${target?.name || target?.email || id}" removed successfully.`);
    } catch (err) {
      console.error('Failed to delete employee account:', err);
      const errorMsg = err.message || 'Failed to delete employee account.';
      showNotice('error', errorMsg);
    } finally {
      setActionLoading(false);
    }
  };

  const retryFetch = () => {
    setLoading(true);
    setError(null);
  };

  return (
    <div className="super-admin-shell">
      <aside className="super-admin-sidebar">
        <div className="super-admin-side-brand"><ShieldCheck size={23} /><span>Super Admin</span></div>
        <button className={`super-admin-nav-item ${activeView === 'overview' ? 'active' : ''}`} onClick={() => setActiveView('overview')}><LayoutDashboard size={18} />Dashboard</button>
        <button className={`super-admin-nav-item ${activeView === 'employees' ? 'active' : ''}`} onClick={() => setActiveView('employees')}><Users size={18} />Employee Management</button>
        <button className={`super-admin-nav-item ${activeView === 'admins' ? 'active' : ''}`} onClick={() => setActiveView('admins')}><Shield size={18} />Admin Management</button>
        <button className={`super-admin-nav-item ${activeView === 'meal-participation' ? 'active' : ''}`} onClick={() => setActiveView('meal-participation')}><ClipboardList size={18} />Meal Participation</button>
      </aside>

      <main className="super-admin-dashboard">
        <div className="super-admin-header">
          <div className="header-title-row">
            <div className="header-icon-wrap"><ShieldCheck size={26} /></div>
            <div>
              <h1>{activeView === 'overview' ? 'Super Admin Dashboard' : activeView === 'admins' ? 'Admin Management' : activeView === 'meal-participation' ? 'Meal Participation' : 'Employee Management'}</h1>
              <p className="subtitle">{activeView === 'overview' ? 'Overview of registered users and account management' : activeView === 'admins' ? 'Create and manage administrator accounts' : activeView === 'meal-participation' ? 'View employee meal selections by date' : 'Manage employee accounts and staff directory'}</p>
            </div>
          </div>
          <div className="header-stats-pill"><Users size={16} /><span>{allUsers.length} Registered Users</span></div>
        </div>

        {notice && <div className={`toast-notice ${notice.type}`}>{notice.type === 'success' ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}<span>{notice.message}</span></div>}

        {activeView === 'overview' && (
          <section className="super-admin-overview">
            <div className="super-admin-stat-grid">
              <article className="super-admin-stat-card"><div className="stat-card-icon employees"><Users size={22} /></div><div><span>Total Employees</span><strong>{totalEmployees}</strong></div></article>
              <article className="super-admin-stat-card"><div className="stat-card-icon admins"><Shield size={22} /></div><div><span>Total Admins</span><strong>{totalAdmins}</strong></div></article>
              <article className="super-admin-stat-card"><div className="stat-card-icon registered"><UserRound size={22} /></div><div><span>Total Registered Users</span><strong>{totalRegisteredUsers}</strong></div></article>
            </div>
            <div className="super-admin-quick-links">
              <h2>Account Management</h2>
              <p>Manage employee and administrator access to Karmic Canteen.</p>
              <div className="super-admin-quick-actions">
                <button className="btn btn-primary" onClick={() => setActiveView('employees')}><Users size={16} />Employee Management</button>
                <button className="btn btn-primary" onClick={() => setActiveView('admins')}><Shield size={16} />Admin Management</button>              </div>
            </div>
          </section>
        )}

        {activeView === 'employees' && (
          <section className="employee-management-section">
            <div className="employee-toolbar">
              <div className="toolbar-filters">
                <div className="search-input-wrapper"><Search size={18} className="search-icon" /><input type="text" className="search-input" placeholder="Search by name, email, employee ID, or department..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} disabled={loading || !!error} aria-label="Search employees" />{searchQuery && <button type="button" className="clear-search-btn" onClick={() => setSearchQuery('')} aria-label="Clear search"><X size={14} /></button>}</div>
                <div className="department-filter-wrapper"><select className="dept-filter-select" value={selectedDepartment} onChange={(e) => setSelectedDepartment(e.target.value)} disabled={loading || !!error} aria-label="Filter by department"><option value="All">All Departments</option>{DEPARTMENTS.map((dept) => <option key={dept} value={dept}>{dept}</option>)}</select></div>
                <div className="department-filter-wrapper"><select className="dept-filter-select" value={selectedStatus} onChange={(e) => setSelectedStatus(e.target.value)} disabled={loading || !!error} aria-label="Filter by status"><option value="All">All Statuses</option><option value="Active">Active</option><option value="Inactive">Inactive</option></select></div>
              </div>
              <div className="toolbar-actions">
                <button
                  type="button"
                  className="btn btn-secondary bulk-upload-btn"
                  onClick={() => setIsBulkModalOpen(true)}
                  disabled={actionLoading}
                >
                  <Upload size={16} /><span>Bulk Upload</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setIsAddModalOpen(true)}
                  disabled={actionLoading}
                >
                  <UserPlus size={16} /><span>Add Employee</span>
                </button>
              </div>
            </div>
            {loading && <div className="superadmin-state-container loading-state"><div className="spinner"></div><p className="state-title">Loading employees from Firestore...</p><span className="state-subtitle">Syncing live directory</span></div>}
            {!loading && error && <div className="superadmin-state-container error-state"><div className="state-icon-badge error"><AlertCircle size={32} /></div><h3 className="state-title">Unable to Load Employees</h3><p className="state-subtitle">{error}</p><button type="button" className="btn btn-secondary retry-btn" onClick={retryFetch}><RefreshCw size={14} /> Retry</button></div>}
            {!loading && !error && <EmployeeTable employees={filteredEmployees} onSelectEmployee={setSelectedEmployee} onInitiateEdit={setEmployeeToEdit} onToggleStatus={setUserToToggleStatus} onInitiateDelete={setEmployeeToDelete} />}
          </section>
        )}

        {activeView === 'meal-participation' && (
          <MealParticipationReport />
        )}

        {activeView === 'admins' && (
  <section className="employee-management-section admin-management-section">
    <div className="employee-toolbar">
      <div>
        <h2 className="admin-list-heading">Registered Administrators</h2>
        <p className="subtitle">
          {admins.length} administrator account{admins.length === 1 ? '' : 's'}
        </p>
      </div>
      <button className="btn btn-primary" onClick={() => setShowAdminForm(v => !v)} disabled={actionLoading}>
        <UserPlus size={16} />Add Admin
      </button>
    </div>

    {showAdminForm && (
      <form className="admin-create-form" onSubmit={handleCreateAdmin}>
        <h3>Create Admin Account</h3>
        <div className="admin-form-grid">
          <label>
            Full name
            <input
              required
              value={adminForm.name}
              onChange={e => setAdminForm({ ...adminForm, name: e.target.value })}
              placeholder="Admin full name"
            />
          </label>
          <label>
            Email address
            <input
              required
              type="email"
              value={adminForm.email}
              onChange={e => setAdminForm({ ...adminForm, email: e.target.value })}
              placeholder="admin@example.com"
            />
          </label>
          <label>
            Temporary password
            <span className="password-input-wrapper">
              <input
                required
                type={showAdminPassword ? 'text' : 'password'}
                minLength={6}
                className="password-input"
                value={adminForm.password}
                onChange={e => setAdminForm({ ...adminForm, password: e.target.value })}
                placeholder="At least 6 characters"
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowAdminPassword(prev => !prev)}
                aria-label={showAdminPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showAdminPassword}
              >
                {showAdminPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </span>
          </label>
        </div>
        <div className="admin-form-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setShowAdminForm(false)}
            disabled={actionLoading}
          >
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={actionLoading}>
            {actionLoading ? 'Creating...' : 'Create Admin'}
          </button>
        </div>
      </form>
    )}

    {admins.length === 0 ? (
      <div className="empty-employee-state">
        <div className="empty-icon-wrap"><Shield size={36} /></div>
        <h3 className="empty-title">No administrators found</h3>
        <p className="empty-subtitle">Create an admin account to grant canteen management access.</p>
      </div>
    ) : (
      <div className="employee-table-container">
        <table className="employee-table">
          <thead>
            <tr>
              <th>Administrator</th>
              <th>Email</th>
              <th>Status</th>
              <th>Created</th>
              <th className="th-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {admins
              .slice()
              .sort((a, b) => (a.name || a.email || '').localeCompare(b.name || b.email || ''))
              .map(admin => {
                const inactive = isUserInactive(admin);
                return (
                <tr key={admin.uid} className={inactive ? 'is-inactive' : ''}>
                  <td className="td-employee">
                    <div className="employee-avatar">
                      {(admin.name || admin.email || 'A').slice(0, 1).toUpperCase()}
                    </div>
                    <div className="employee-name-block">
                      <span className="employee-name">
                        {admin.name || 'Unnamed Admin'}
                      </span>
                      <span className="employee-role-badge">Admin</span>
                    </div>
                  </td>
                  <td className="td-email">{admin.email || '—'}</td>
                  <td className="td-status">
                    <span className={`details-status-pill ${inactive ? 'is-inactive' : ''}`}>
                      {inactive ? 'Inactive' : 'Active'}
                    </span>
                  </td>
                  <td>{admin.createdAt ? (admin.createdAt.toDate?.() ?? new Date(admin.createdAt)).toLocaleDateString() : '—'}</td>
                  <td className="td-actions">
                    <button
                      type="button"
                      className={`btn-action-status ${inactive ? 'is-activate' : 'is-block'}`}
                      onClick={() => setUserToToggleStatus(admin)}
                      disabled={actionLoading}
                      title={inactive ? `Activate ${admin.name || admin.email}` : `Block ${admin.name || admin.email}`}
                      aria-label={inactive ? `Activate ${admin.name || admin.email}` : `Block ${admin.name || admin.email}`}
                    >
                      {inactive ? <CheckCircle2 size={14} /> : <Ban size={14} />}
                      <span className="btn-action-text">{inactive ? 'Activate' : 'Block'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-action-delete"
                      onClick={() => setAdminToRemove(admin)}
                      disabled={actionLoading}
                    >
                      <Trash2 size={14} />
                      <span className="btn-action-text">Remove</span>
                    </button>
                  </td>
                </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    )}
  </section>
)}
      </main>

      <EmployeeDetailsModal isOpen={!!selectedEmployee} employee={selectedEmployee} onClose={() => setSelectedEmployee(null)} onEdit={(employee) => { setSelectedEmployee(null); setEmployeeToEdit(employee); }} />
      <AddEmployeeModal isOpen={isAddModalOpen} onClose={() => setIsAddModalOpen(false)} onAddEmployee={handleAddEmployee} loading={actionLoading} existingEmployees={employees} />
      <BulkUploadModal isOpen={isBulkModalOpen} onClose={() => setIsBulkModalOpen(false)} onBulkInsert={handleBulkInsert} existingEmployees={employees} inserting={actionLoading} />
      <EditEmployeeModal isOpen={!!employeeToEdit} employee={employeeToEdit} onClose={() => setEmployeeToEdit(null)} onSave={handleSaveEditEmployee} loading={actionLoading} existingEmployees={employees} />
      <DeleteEmployeeModal isOpen={!!employeeToDelete} employee={employeeToDelete} onClose={() => setEmployeeToDelete(null)} onConfirm={handleConfirmDelete} loading={actionLoading} />

      {userToToggleStatus && (() => {
        const inactive = isUserInactive(userToToggleStatus);
        const displayName = userToToggleStatus.name || userToToggleStatus.email || 'this account';
        const roleLabel = userToToggleStatus.role === 'admin' ? 'Administrator' : 'Employee';
        return (
          <div className="superadmin-modal-overlay" onClick={() => !actionLoading && setUserToToggleStatus(null)}>
            <div className="superadmin-modal-card delete-dialog-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
              <div className="delete-dialog-header">
                <div
                  className="delete-icon-badge"
                  style={inactive ? { background: 'rgba(5, 150, 105, 0.12)', color: '#059669' } : undefined}
                >
                  {inactive ? <CheckCircle2 size={24} /> : <Ban size={24} />}
                </div>
                <button className="modal-close-btn" onClick={() => setUserToToggleStatus(null)} disabled={actionLoading} aria-label="Close"><X size={18} /></button>
              </div>
              <div className="delete-dialog-body">
                <h2 className="delete-dialog-title">
                  {inactive ? `Activate ${roleLabel}?` : `Block ${roleLabel}?`}
                </h2>
                <p className="delete-dialog-text">
                  {inactive ? (
                    <>Reactivate <strong>{displayName}</strong> so they can sign in and access Karmic Canteen again?</>
                  ) : (
                    <>Mark <strong>{displayName}</strong> as inactive? They will be signed out and blocked from accessing Karmic Canteen until reactivated. Historical meal records are preserved.</>
                  )}
                </p>
              </div>
              <div className="superadmin-modal-actions">
                <button className="btn btn-secondary" onClick={() => setUserToToggleStatus(null)} disabled={actionLoading}>Cancel</button>
                <button
                  className={inactive ? 'btn btn-primary' : 'btn btn-danger'}
                  onClick={handleConfirmToggleStatus}
                  disabled={actionLoading}
                >
                  {actionLoading ? 'Updating...' : inactive ? 'Confirm Activate' : 'Confirm Block'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {adminToRemove && (
  <div className="superadmin-modal-overlay" onClick={() => !actionLoading && setAdminToRemove(null)}>
    <div className="superadmin-modal-card delete-dialog-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
      <div className="delete-dialog-header">
        <div className="delete-icon-badge"><AlertCircle size={24} /></div>
        <button className="modal-close-btn" onClick={() => setAdminToRemove(null)} disabled={actionLoading} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="delete-dialog-body">
        <h2 className="delete-dialog-title">Remove Admin?</h2>
        <p className="delete-dialog-text">Are you sure you want to remove <strong>{adminToRemove ? (adminToRemove.name || adminToRemove.email) : ''}</strong>? This permanently removes their Firebase login and admin profile. Historical meal records are preserved.</p>
      </div>
      <div className="superadmin-modal-actions">
        <button className="btn btn-secondary" onClick={() => setAdminToRemove(null)} disabled={actionLoading}>Cancel</button>
        <button className="btn btn-danger" onClick={handleRemoveAdmin} disabled={actionLoading}>{actionLoading ? 'Removing...' : 'Confirm Remove'}</button>
      </div>
    </div>
  </div>
)}
    </div>
  );
};

export default SuperAdminDashboard;
