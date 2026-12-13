import { useCallback, useEffect, useState } from 'react';
import { UiButton } from '../../components/DesignSystem';
import { ApiAlert, EmptyState, LoadingBlock, Modal, StatusBadge } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { adminService } from '../../services/adminService';
import {
  formatNairaFromKobo,
  formatPercentFromBps,
  formatUtcDate,
  formatUtcDateTime,
  parseKobo,
} from '../../utils/kobo';
import { AdminPayInModal, AdminTestRunsDrawer } from './AdminPayInModal';

const WALLET_PALETTES = ['#EBF6FE', '#F0F7FF', '#ECFDF5', '#FFFBEB'];

function maskAccountNumber(num) {
  if (!num) return 'Not provisioned';
  return `******${String(num).slice(-4)} NGN`;
}

function sumConfirmedForUser(payments, userId) {
  let total = 0n;
  for (const p of payments) {
    if (p.user_id === userId && p.classification === 'CONFIRMED_SALARY') {
      total += parseKobo(p.net_amount_kobo || '0');
    }
  }
  return total.toString();
}

function formatOrdinalLongDate(dateObj = new Date()) {
  const weekday = dateObj.toLocaleDateString('en-US', { weekday: 'long' });
  const month = dateObj.toLocaleDateString('en-US', { month: 'long' });
  const year = dateObj.getFullYear();
  const d = dateObj.getDate();
  const mod100 = d % 100;
  let suffix = 'th';
  if (mod100 < 11 || mod100 > 13) {
    if (d % 10 === 1) suffix = 'st';
    else if (d % 10 === 2) suffix = 'nd';
    else if (d % 10 === 3) suffix = 'rd';
  }
  return { weekday, rest: `${month} ${d}${suffix}, ${year}` };
}

function getTimeGreeting() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good Morning';
  if (hr < 17) return 'Good Afternoon';
  return 'Good Evening';
}

function formatShortJoinDate(isoStr) {
  if (!isoStr) return 'Nov 21, 2025';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return formatUtcDate(isoStr);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function AdminOverviewPage({ navigate }) {
  const { adminSession } = useAuth();
  const [overview, setOverview] = useState(null);
  const [recentUsers, setRecentUsers] = useState([]);
  const [recentPayments, setRecentPayments] = useState([]);
  const [userSearch, setUserSearch] = useState('');
  const [paymentSearch, setPaymentSearch] = useState('');
  const [selectedUserRows, setSelectedUserRows] = useState({});
  const [selectedPayment, setSelectedPayment] = useState(null);
  const [runsOpen, setRunsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, us, sp] = await Promise.all([
        adminService.getOverview(),
        adminService.listUsers({ page: 1, page_size: 20 }),
        adminService.listSalaryPayments({ page: 1, page_size: 20 }),
      ]);
      setOverview(ov);
      setRecentUsers(us.items || []);
      setRecentPayments(sp.items || []);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  if (loading) return <LoadingBlock label="Loading admin overview..." />;

  const { weekday, rest } = formatOrdinalLongDate(new Date());
  const totalUsers = Number(overview?.total_users || 0);
  const verifiedUsers = Number(overview?.verified_users || 0);
  const unverifiedUsers = Number(overview?.unverified_users || 0);
  const verificationRate = totalUsers > 0 ? Math.round((verifiedUsers / totalUsers) * 100) : 0;

  const userLookup = {};
  recentUsers.forEach((u) => {
    userLookup[u.id] = u;
  });

  const filteredUsers = recentUsers.filter((u) => {
    if (!userSearch.trim()) return true;
    const q = userSearch.toLowerCase();
    return `${u.first_name || ''} ${u.last_name || ''} ${u.email || ''}`.toLowerCase().includes(q);
  });

  const filteredPayments = recentPayments.filter((p) => {
    if (!paymentSearch.trim()) return true;
    const q = paymentSearch.toLowerCase();
    const u = userLookup[p.user_id];
    const hay = `${u?.first_name || ''} ${u?.last_name || ''} ${u?.email || ''} ${p.provider_reference || ''} ${p.id || ''}`.toLowerCase();
    return hay.includes(q);
  });

  const visibleUsers = filteredUsers.slice(0, 7);
  const visiblePayments = filteredPayments.slice(0, 7);
  const allUsersChecked =
    visibleUsers.length > 0 && visibleUsers.every((u) => Boolean(selectedUserRows[u.id]));

  const toggleAllUsers = () => {
    if (allUsersChecked) {
      setSelectedUserRows({});
    } else {
      const next = {};
      visibleUsers.forEach((u) => {
        next[u.id] = true;
      });
      setSelectedUserRows(next);
    }
  };

  const disbursedEmployeeCount = new Set(
    recentPayments
      .filter((p) => p.classification === 'CONFIRMED_SALARY' && p.user_id)
      .map((p) => p.user_id)
  ).size;

  return (
    <div className="ps-page-shell">
      {/* Greeting & Date Header */}
      <div className="ps-page-top">
        <div>
          <h1 className="ps-adm-greeting">
            {getTimeGreeting()}, {adminSession?.firstName || 'Marcus'}!
          </h1>
          <p className="ps-adm-date">
            <strong>{weekday},</strong> <span>{rest}</span>
          </p>
        </div>
      </div>

      <ApiAlert error={error} onRetry={loadAll} />

      {/* 4-Column Soft-Blue KPI Strip */}
      {overview && (
        <section className="ps-wd-kpi-grid" aria-label="Admin Platform KPIs">
          <div className="ps-wd-kpi-card">
            <div className="ps-kpi-card-top">
              <span>Total Users</span>
              <button
                type="button"
                className="ps-kpi-chevron"
                style={{ border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}
                onClick={() => navigate('/admin/users')}
                aria-label="Open Total Users"
              >
                &rsaquo;
              </button>
            </div>
            <div className="ps-wd-kpi-val">{totalUsers}</div>
            <div className="row-between" style={{ fontSize: '0.76rem' }}>
              <span className="ps-wd-kpi-sub">Enrolled Employees</span>
              <button
                type="button"
                className="ps-link-btn"
                style={{ fontSize: '0.76rem' }}
                onClick={() => navigate('/admin/users')}
              >
                Browse/view all
              </button>
            </div>
          </div>

          <div className="ps-wd-kpi-card">
            <div className="ps-kpi-card-top">
              <span>Verified Users</span>
              <button
                type="button"
                className="ps-kpi-chevron"
                style={{ border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}
                onClick={() => navigate('/admin/users')}
                aria-label="Open Verified Users"
              >
                &rsaquo;
              </button>
            </div>
            <div className="ps-wd-kpi-val">{verifiedUsers}</div>
            <div className="ps-wd-kpi-sub">{verificationRate}% verification rate</div>
          </div>

          <div className="ps-wd-kpi-card">
            <div className="ps-kpi-card-top">
              <span>Pending Verification</span>
              <button
                type="button"
                className="ps-kpi-chevron"
                style={{ border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}
                onClick={() => navigate('/admin/users')}
                aria-label="Open Pending Verification"
              >
                &rsaquo;
              </button>
            </div>
            <div className="ps-wd-kpi-val">{unverifiedUsers}</div>
            <div className="ps-wd-kpi-sub">Pending compliance ID review</div>
          </div>

          <div className="ps-wd-kpi-card">
            <div className="ps-kpi-card-top">
              <span>Total Salary Paid</span>
              <button
                type="button"
                className="ps-kpi-chevron"
                style={{ border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}
                onClick={() => navigate('/admin/operations')}
                aria-label="Open Salary Ledger"
              >
                &rsaquo;
              </button>
            </div>
            <div className="ps-wd-kpi-val">
              {formatNairaFromKobo(overview.total_confirmed_salary_kobo || '0')}
            </div>
            <div className="ps-wd-kpi-sub">
              disbursed to {disbursedEmployeeCount || verifiedUsers} employees
            </div>
          </div>
        </section>
      )}

      {/* Dual Side-by-Side Data Panels inside Rounded Container */}
      <div className="ps-dest-container">
        <div className="ps-adm-dual-grid">
          {/* Left Panel: Recent Users */}
          <section className="ps-panel" aria-label="Recent Users">
            <div className="ps-panel-head" style={{ gap: '12px' }}>
              <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.02rem' }}>
                Recent Users
              </h2>

              <div className="ps-search-box" style={{ width: 170 }}>
                <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                  <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
                <input
                  type="search"
                  placeholder="Search"
                  style={{ width: '100%' }}
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                />
              </div>
            </div>

            {visibleUsers.length === 0 ? (
              <EmptyState title="No users registered yet" description="Registered customers will appear here." />
            ) : (
              <div className="desktop-table-wrap">
                <table className="ps-figma-table">
                  <thead>
                    <tr>
                      <th style={{ width: 32 }}>
                        <input
                          type="checkbox"
                          aria-label="Select all recent users"
                          checked={allUsersChecked}
                          onChange={toggleAllUsers}
                        />
                      </th>
                      <th>Employee</th>
                      <th>Joined</th>
                      <th>Verification</th>
                      <th>Status</th>
                      <th style={{ textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleUsers.map((u) => {
                      const isVerified = u.kyc_status === 'APPROVED';
                      const isActive = u.is_active !== false;
                      return (
                        <tr key={u.id}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Select ${u.first_name} ${u.last_name}`}
                              checked={Boolean(selectedUserRows[u.id])}
                              onChange={(e) =>
                                setSelectedUserRows((prev) => ({
                                  ...prev,
                                  [u.id]: e.target.checked,
                                }))
                              }
                            />
                          </td>
                          <td>
                            <strong style={{ display: 'block', color: '#0B121E', fontSize: '0.82rem' }}>
                              {u.first_name} {u.last_name}
                            </strong>
                            <span className="muted ps-adm-email-clip">
                              {u.email}
                            </span>
                          </td>
                          <td style={{ fontSize: '0.8rem', color: '#111827', whiteSpace: 'nowrap' }}>
                            {formatShortJoinDate(u.created_at)}
                          </td>
                          <td style={{ fontSize: '0.8rem', color: isVerified ? '#111827' : '#D97706' }}>
                            {isVerified ? 'Verified' : 'Pending'}
                          </td>
                          <td>
                            <span className={`ps-status-pill ${isActive ? 'success' : 'pending'}`}>
                              {isActive ? 'Active' : 'Inactive'}
                            </span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <button
                              type="button"
                              className="ps-sr-icon-btn"
                              aria-label={`Inspect ${u.first_name}`}
                              onClick={() => navigate(`/admin/users/${u.id}`)}
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                                <path
                                  d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12Z"
                                  stroke="currentColor"
                                  strokeWidth="1.7"
                                />
                                <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.7" />
                              </svg>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="ps-table-footer">
              <span className="muted text-xs">
                Showing {visibleUsers.length} of {filteredUsers.length} activity entries
              </span>
              <button
                type="button"
                className="ps-link-btn"
                style={{ fontSize: '0.78rem' }}
                onClick={() => navigate('/admin/users')}
              >
                View Full List &rsaquo;
              </button>
            </div>
          </section>

          {/* Right Panel: Recent Salary payment */}
          <section className="ps-panel" aria-label="Recent Salary payment">
            <div className="ps-panel-head" style={{ gap: '12px' }}>
              <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.02rem' }}>
                Recent Salary payment
              </h2>

              <div className="ps-search-box" style={{ width: 170 }}>
                <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                  <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
                <input
                  type="search"
                  placeholder="Search"
                  style={{ width: '100%' }}
                  value={paymentSearch}
                  onChange={(e) => setPaymentSearch(e.target.value)}
                />
              </div>
            </div>

            {visiblePayments.length === 0 ? (
              <EmptyState title="No salary payments yet" description="Confirmed or held salary credits appear here." />
            ) : (
              <div className="desktop-table-wrap">
                <table className="ps-figma-table">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Pay ID</th>
                      <th>Status</th>
                      <th>Amount</th>
                      <th style={{ textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePayments.map((p) => {
                      const emp = userLookup[p.user_id];
                      const empName = emp
                        ? `${emp.first_name || ''} ${emp.last_name || ''}`.trim()
                        : 'Employee';
                      const empEmail = emp?.email || 'employee@paysplit.ng';
                      const payRef =
                        p.provider_reference || `pay-sal-${String(p.id).slice(0, 4)}`;
                      const isCompleted =
                        p.status === 'COMPLETED' || p.status === 'PROCESSED' || p.status === 'SUCCESS';

                      return (
                        <tr key={p.id}>
                          <td>
                            <div className="ps-row-dest">
                              <span className="ps-tx-badge-icon wallet" aria-hidden="true">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                                  <path
                                    d="M12 3a9 9 0 1 0 9 9"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                  />
                                  <path
                                    d="M15.5 3.5H20.5V8.5M20.5 3.5L14.5 9.5"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  />
                                </svg>
                              </span>
                              <div>
                                <strong style={{ display: 'block', color: '#0B121E', fontSize: '0.82rem' }}>
                                  {empName}
                                </strong>
                                <span className="muted ps-adm-email-clip">
                                  {empEmail}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td className="mono" style={{ fontSize: '0.78rem', color: '#111827' }}>
                            {payRef}
                          </td>
                          <td>
                            <span className={`ps-status-pill ${isCompleted ? 'success' : 'pending'}`}>
                              {isCompleted ? 'Completed' : p.status}
                            </span>
                          </td>
                          <td>
                            <strong className="ps-tx-amt-wallet">
                              -{formatNairaFromKobo(p.net_amount_kobo || '0')}
                            </strong>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <button
                              type="button"
                              className="ps-sr-icon-btn"
                              aria-label="Inspect salary payment"
                              onClick={() => setSelectedPayment(p)}
                            >
                              <svg width="15" height="15" viewBox="0 0 20 20" fill="none">
                                <path
                                  d="M10 3v9M6.5 6.5 10 3l3.5 3.5M4 13v2.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V13"
                                  stroke="currentColor"
                                  strokeWidth="1.6"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="ps-table-footer">
              <span className="muted text-xs">
                Showing {visiblePayments.length} of {filteredPayments.length} activity entries
              </span>
              <button
                type="button"
                className="ps-link-btn"
                style={{ fontSize: '0.78rem' }}
                onClick={() => navigate('/admin/operations')}
              >
                View Full Ledger &rsaquo;
              </button>
            </div>
          </section>
        </div>
      </div>

      <Modal open={Boolean(selectedPayment)} title="Salary Payment Detail" onClose={() => setSelectedPayment(null)}>
        {selectedPayment && (
          <div className="stack-md">
            <div className="stack-xs text-sm">
              <div className="row-between">
                <span className="muted">Gross Amount</span>
                <strong className="mono">{formatNairaFromKobo(selectedPayment.gross_amount_kobo)}</strong>
              </div>
              <div className="row-between">
                <span className="muted">Net Credit</span>
                <strong className="mono">{formatNairaFromKobo(selectedPayment.net_amount_kobo)}</strong>
              </div>
              <div className="row-between">
                <span className="muted">Unallocated Available</span>
                <span className="mono">{formatNairaFromKobo(selectedPayment.unallocated_available_kobo)}</span>
              </div>
              <div className="row-between">
                <span className="muted">Classification</span>
                <StatusBadge status={selectedPayment.classification} />
              </div>
              <div className="row-between">
                <span className="muted">Status</span>
                <StatusBadge status={selectedPayment.status} />
              </div>
              <div className="row-between">
                <span className="muted">Provider Reference</span>
                <span className="mono text-xs">{selectedPayment.provider_reference}</span>
              </div>
            </div>
            <UiButton
              variant="primary"
              size="sm"
              withArrow
              onClick={() => {
                const uid = selectedPayment.user_id;
                setSelectedPayment(null);
                navigate(`/admin/users/${uid}`);
              }}
            >
              Inspect Customer Profile
            </UiButton>
          </div>
        )}
      </Modal>

      <AdminTestRunsDrawer open={runsOpen} onClose={() => setRunsOpen(false)} />
    </div>
  );
}

function formatJoinDateWithTime(isoStr) {
  if (!isoStr) return 'Nov 21, 2025 | 12:00PM';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return formatUtcDate(isoStr);
  const datePart = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const timePart = d
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(' ', '');
  return `${datePart} | ${timePart}`;
}

function formatOrdinalDayShort(dayNum) {
  if (!dayNum) return '28th';
  const n = Number(dayNum);
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

function latestSalaryForUser(payments, userId) {
  const userPays = payments.filter(
    (p) => p.user_id === userId && p.classification === 'CONFIRMED_SALARY'
  );
  if (userPays.length === 0) return '0';
  return userPays[0].net_amount_kobo || '0';
}

export function AdminUsersPage({ navigate }) {
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [userDetailsMap, setUserDetailsMap] = useState({});
  const [salaryPayments, setSalaryPayments] = useState([]);
  const [searchQ, setSearchQ] = useState('');
  const [kycFilter, setKycFilter] = useState('ALL'); // ALL | VERIFIED | UNVERIFIED
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [payinUser, setPayinUser] = useState(null);
  const [runsOpen, setRunsOpen] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, us, sp] = await Promise.all([
        adminService.getOverview(),
        adminService.listUsers({ q: searchQ.trim() || undefined, page: 1, page_size: 100 }),
        adminService.listSalaryPayments({ classification: 'CONFIRMED_SALARY', page: 1, page_size: 100 }),
      ]);
      const items = us.items || [];
      setOverview(ov);
      setUsers(items);
      setSalaryPayments(sp.items || []);

      const details = await Promise.all(
        items.slice(0, 30).map((u) => adminService.getUser(u.id).catch(() => null))
      );
      const map = {};
      details.forEach((d) => {
        if (d) map[d.id] = d;
      });
      setUserDetailsMap(map);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [searchQ]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const filteredUsers = users.filter((u) => {
    if (kycFilter === 'VERIFIED') return u.kyc_status === 'APPROVED';
    if (kycFilter === 'UNVERIFIED') return u.kyc_status !== 'APPROVED';
    return true;
  });

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const pagedUsers = filteredUsers.slice((safePage - 1) * pageSize, safePage * pageSize);

  if (loading) return <LoadingBlock label="Loading employee directory..." />;

  const totalUsers = Number(overview?.total_users || 0);
  const verifiedUsers = Number(overview?.verified_users || 0);
  const unverifiedUsers = Number(overview?.unverified_users || 0);
  const verificationRate = totalUsers > 0 ? Math.round((verifiedUsers / totalUsers) * 100) : 0;

  return (
    <div className="ps-page-shell">
      {/* Page Title & Breadcrumb */}
      <div className="ps-page-top">
        <div>
          <h1 className="ps-page-title">Users</h1>
          <nav className="ps-breadcrumb" aria-label="Breadcrumb">
            <button type="button" onClick={() => navigate('/admin/overview')}>
              Dashboard
            </button>
            <span>/</span>
            <span>Manage Users</span>
          </nav>
        </div>
      </div>

      <ApiAlert error={error} onRetry={loadAll} />

      {/* 3-Column Soft-Blue KPI Strip */}
      {overview && (
        <section className="ps-adm-3kpi-grid" aria-label="User Directory KPIs">
          <div className="ps-wd-kpi-card">
            <div className="ps-kpi-card-top">
              <span>Total Users</span>
              <span className="ps-kpi-chevron">&rsaquo;</span>
            </div>
            <div className="ps-wd-kpi-val">{totalUsers}</div>
            <div className="ps-wd-kpi-sub">Enrolled Employees</div>
          </div>

          <div className="ps-wd-kpi-card">
            <div className="ps-kpi-card-top">
              <span>Verified Users</span>
              <span className="ps-kpi-chevron">&rsaquo;</span>
            </div>
            <div className="ps-wd-kpi-val">{verifiedUsers}</div>
            <div className="ps-wd-kpi-sub">{verificationRate}% verification rate</div>
          </div>

          <div className="ps-wd-kpi-card">
            <div className="ps-kpi-card-top">
              <span>Pending Verification</span>
              <span className="ps-kpi-chevron">&rsaquo;</span>
            </div>
            <div className="ps-wd-kpi-val">{unverifiedUsers}</div>
            <div className="ps-wd-kpi-sub">Pending compliance ID review</div>
          </div>
        </section>
      )}

      {/* Main Rounded Outer Container */}
      <div className="ps-dest-container ps-adm-outer-wrap">
        <section className="ps-panel" aria-label="All Employee Directory">
          <div className="ps-panel-head" style={{ gap: '12px', flexWrap: 'wrap' }}>
            <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.05rem' }}>
              All Employee
            </h2>

            <div className="ps-panel-controls">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setCurrentPage(1);
                  loadAll();
                }}
                className="ps-search-box"
                style={{ width: 200 }}
              >
                <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                  <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
                <input
                  id="manage-users-search"
                  type="search"
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  placeholder="Search"
                  style={{ width: '100%' }}
                />
              </form>

              <div className="ps-filter-pills" role="group" aria-label="Filter users by KYC status">
                {[
                  ['ALL', 'All'],
                  ['VERIFIED', 'Verified'],
                  ['UNVERIFIED', 'Unverified'],
                ].map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className={`ps-filter-pill${kycFilter === val ? ' active' : ''}`}
                    onClick={() => {
                      setKycFilter(val);
                      setCurrentPage(1);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {pagedUsers.length === 0 ? (
            <EmptyState
              title="No users matching filters"
              description="Try switching status filter pills or clearing the search query."
            />
          ) : (
            <div className="desktop-table-wrap">
              <table className="ps-figma-table ps-adm-users-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Country</th>
                    <th>Date Joined</th>
                    <th>KYC Verification</th>
                    <th>Salary Account</th>
                    <th>Total Amount paid</th>
                    <th>Pay date</th>
                    <th>Salary Amount</th>
                    <th style={{ textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedUsers.map((u) => {
                    const detail = userDetailsMap[u.id];
                    const va = detail?.virtual_account;
                    const isVerified = u.kyc_status === 'APPROVED';
                    const payEligible = Boolean(isVerified && va && va.status === 'ACTIVE');
                    const totalPaid = sumConfirmedForUser(salaryPayments, u.id);
                    const lastSalary = latestSalaryForUser(salaryPayments, u.id);
                    const countryDisplay =
                      u.country_code === 'NG' || !u.country_code ? 'Nigeria' : u.country_code;
                    const bankDisplay = va?.bank_name
                      ? `${va.bank_name} / PaySplit`
                      : 'Providus Bank / PaySplit';

                    return (
                      <tr key={u.id}>
                        <td>
                          <button
                            type="button"
                            className="ps-adm-emp-link"
                            onClick={() => navigate(`/admin/users/${u.id}`)}
                          >
                            {u.first_name} {u.last_name}
                          </button>
                          <span className="muted ps-adm-email-clip" style={{ maxWidth: 145 }}>
                            {u.email}
                          </span>
                        </td>
                        <td style={{ fontSize: '0.8rem', color: '#111827' }}>{countryDisplay}</td>
                        <td style={{ fontSize: '0.78rem', color: '#111827', whiteSpace: 'nowrap' }}>
                          {formatJoinDateWithTime(u.created_at)}
                        </td>
                        <td>
                          <div
                            style={{
                              fontSize: '0.78rem',
                              fontWeight: 600,
                              color: isVerified ? '#16A34A' : '#D97706',
                            }}
                          >
                            {isVerified ? 'Verified' : 'Pending'}
                          </div>
                          <div className="muted" style={{ fontSize: '0.7rem' }}>
                            {isVerified ? 'BVN + Biometrics ID' : 'Awaiting ID check'}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontSize: '0.78rem', fontWeight: 500, color: '#111827' }}>
                            {bankDisplay}
                          </div>
                          <div className="mono muted" style={{ fontSize: '0.71rem' }}>
                            {maskAccountNumber(va?.account_number)}
                          </div>
                        </td>
                        <td>
                          <strong style={{ fontSize: '0.82rem', color: '#0B121E' }}>
                            {formatNairaFromKobo(totalPaid)}
                          </strong>
                        </td>
                        <td style={{ fontSize: '0.8rem', color: '#111827' }}>
                          {formatOrdinalDayShort(u.expected_salary_day)}
                        </td>
                        <td>
                          <strong style={{ fontSize: '0.82rem', color: '#0B121E' }}>
                            {formatNairaFromKobo(lastSalary)}
                          </strong>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="ps-adm-action-cell">
                            <button
                              type="button"
                              className={`ps-adm-pay-btn${payEligible ? '' : ' disabled'}`}
                              disabled={!payEligible}
                              title={
                                payEligible
                                  ? 'Initiate Paystack sandbox test pay-in'
                                  : 'Requires Approved KYC & Active Virtual Account'
                              }
                              onClick={() => setPayinUser(u)}
                            >
                              Pay salary
                            </button>
                            <button
                              type="button"
                              className="ps-sr-icon-btn"
                              aria-label={`Inspect ${u.first_name}`}
                              onClick={() => navigate(`/admin/users/${u.id}`)}
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                                <path
                                  d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12Z"
                                  stroke="currentColor"
                                  strokeWidth="1.7"
                                />
                                <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.7" />
                              </svg>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination Footer */}
          <div className="ps-table-footer">
            <span className="muted text-xs">
              Showing {pagedUsers.length} of {filteredUsers.length} activity entries
            </span>

            <div className="ps-pagination-row" aria-label="Pagination">
              <button
                type="button"
                className="ps-page-arrow"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
              >
                &lsaquo;
              </button>

              {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => (
                <button
                  key={pageNum}
                  type="button"
                  className={`ps-page-num${safePage === pageNum ? ' active' : ''}`}
                  onClick={() => setCurrentPage(pageNum)}
                >
                  {pageNum}
                </button>
              ))}

              <button
                type="button"
                className="ps-page-arrow"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Next page"
              >
                &rsaquo;
              </button>
            </div>
          </div>
        </section>
      </div>

      <AdminPayInModal
        targetUser={payinUser}
        open={Boolean(payinUser)}
        onClose={() => setPayinUser(null)}
        onCompleted={loadAll}
      />
      <AdminTestRunsDrawer open={runsOpen} onClose={() => setRunsOpen(false)} />
    </div>
  );
}

function formatIsoJoinDate(isoStr) {
  if (!isoStr) return '2026-02-14';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr).slice(0, 10);
  return d.toISOString().slice(0, 10);
}

export function AdminUserDetailPage({ userId, navigate }) {
  const [userDetail, setUserDetail] = useState(null);
  const [destinations, setDestinations] = useState({ wallets: [], beneficiaries: [], rules: [] });
  const [salaryPayments, setSalaryPayments] = useState([]);
  const [executions, setExecutions] = useState([]);
  const [activeTab, setActiveTab] = useState('transactions'); // transactions | split | wallets | beneficiary | profile
  const [txFilter, setTxFilter] = useState('ALL'); // ALL | WALLET | BENEFICIARY
  const [txSearch, setTxSearch] = useState('');
  const [txPage, setTxPage] = useState(1);
  const [selectedActivityRows, setSelectedActivityRows] = useState({});
  const [splitSearch, setSplitSearch] = useState('');
  const [splitFilter, setSplitFilter] = useState('ALL'); // ALL | ACTIVE | PAUSED
  const [selectedSplitRows, setSelectedSplitRows] = useState({});
  const [walletActSearch, setWalletActSearch] = useState('');
  const [walletActFilter, setWalletActFilter] = useState('ALL'); // ALL | IN | OUT
  const [walletActPage, setWalletActPage] = useState(1);
  const [selectedWalletActRows, setSelectedWalletActRows] = useState({});
  const [benSearch, setBenSearch] = useState('');
  const [benFilter, setBenFilter] = useState('ALL'); // ALL | ACTIVE | PAUSED
  const [selectedBenRows, setSelectedBenRows] = useState({});
  const [inspectedBen, setInspectedBen] = useState(null);
  const [payinOpen, setPayinOpen] = useState(false);
  const [copiedVa, setCopiedVa] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [uRes, destRes, payRes, execRes] = await Promise.all([
        adminService.getUser(userId),
        adminService.getUserDestinations(userId),
        adminService.listSalaryPayments({ user_id: userId, page: 1, page_size: 50 }),
        adminService.listSplitExecutions({ page: 1, page_size: 50 }),
      ]);
      setUserDetail(uRes);
      setDestinations(destRes);
      setSalaryPayments(payRes.items || []);
      setExecutions((execRes.items || []).filter((ex) => ex.user_id === userId));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  if (loading) return <LoadingBlock label="Loading customer profile..." />;
  if (!userDetail) {
    return (
      <div className="ps-page-shell">
        <ApiAlert error={error} onRetry={loadAll} />
        <UiButton variant="outline" onClick={() => navigate('/admin/users')}>
          Back to Manage Users
        </UiButton>
      </div>
    );
  }

  const wallets = destinations.wallets || [];
  const beneficiaries = destinations.beneficiaries || [];
  const rules = destinations.rules || [];
  const activeRules = rules.filter((r) => r.status === 'ACTIVE');
  const isVerified = userDetail.kyc_status === 'APPROVED';
  const payEligible = Boolean(
    isVerified &&
      userDetail.virtual_account &&
      userDetail.virtual_account.status === 'ACTIVE'
  );
  const totalConfirmedPaidKobo = sumConfirmedForUser(salaryPayments, userDetail.id);

  // Sum cumulative wallet balance
  let cumulativeWalletKobo = 0n;
  wallets.forEach((w) => {
    cumulativeWalletKobo += parseKobo(w.balance_kobo || '0');
  });

  const walletLookup = {};
  wallets.forEach((w) => {
    walletLookup[w.id] = w;
  });
  const benLookup = {};
  beneficiaries.forEach((b) => {
    benLookup[b.id] = b;
  });

  // Build unified Financial Activity rows matching Figma table
  const executionItems = executions.flatMap((ex) =>
    (ex.items || []).map((it) => {
      const isWallet = it.target_type === 'WALLET';
      const w = isWallet ? walletLookup[it.target_id] : null;
      const b = !isWallet ? benLookup[it.target_id] : null;
      const destTitle = isWallet
        ? `${w?.name || 'Savings'} Wallet`
        : `Transfer to ${b?.name || b?.account_name || 'Beneficiary'}`;
      const categoryLabel = isWallet
        ? w?.category || 'Savings'
        : b?.category || 'Transfer';
      return {
        id: it.id,
        kind: isWallet ? 'WALLET' : 'BENEFICIARY',
        reference: it.provider_reference || `PAY-${String(it.id).slice(0, 8).toUpperCase()}`,
        destination: destTitle,
        category: categoryLabel,
        date: it.executed_at || ex.executed_at,
        status: it.status || 'SUCCESS',
        amountKobo: it.allocated_amount_kobo || '0',
        isInflow: false,
      };
    })
  );

  const salaryActivityRows = salaryPayments.map((p) => ({
    id: `sal-${p.id}`,
    kind: 'SALARY',
    reference: p.provider_reference || `PAY-${String(p.id).slice(0, 8).toUpperCase()}`,
    destination: p.sender_name ? `Transfer from ${p.sender_name}` : 'Salary Credit Inflow',
    category: 'Salary',
    date: p.created_at,
    status: p.status || 'SUCCESS',
    amountKobo: p.net_amount_kobo || '0',
    isInflow: true,
  }));

  const combinedActivity = [...executionItems, ...salaryActivityRows].sort(
    (a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime()
  );

  const filteredActivity = combinedActivity.filter((row) => {
    if (txFilter === 'WALLET' && row.kind !== 'WALLET') return false;
    if (txFilter === 'BENEFICIARY' && row.kind !== 'BENEFICIARY') return false;
    if (txSearch.trim()) {
      const q = txSearch.toLowerCase();
      return `${row.reference} ${row.destination} ${row.category}`.toLowerCase().includes(q);
    }
    return true;
  });

  const txPageSize = 10;
  const txTotalPages = Math.max(1, Math.ceil(filteredActivity.length / txPageSize));
  const safeTxPage = Math.min(txPage, txTotalPages);
  const pagedActivity = filteredActivity.slice(
    (safeTxPage - 1) * txPageSize,
    safeTxPage * txPageSize
  );

  const allActivityChecked =
    pagedActivity.length > 0 && pagedActivity.every((r) => Boolean(selectedActivityRows[r.id]));

  const toggleAllActivity = () => {
    if (allActivityChecked) {
      setSelectedActivityRows({});
    } else {
      const next = {};
      pagedActivity.forEach((r) => {
        next[r.id] = true;
      });
      setSelectedActivityRows(next);
    }
  };

  const fullName = `${userDetail.first_name || ''} ${userDetail.last_name || ''}`.trim() || 'Employee';
  const countryDisplay =
    userDetail.country_code === 'NG' || !userDetail.country_code ? 'Nigeria' : userDetail.country_code;
  const uniqueBenCategories = new Set(
    beneficiaries.map((b) => b.category || 'General')
  ).size;

  return (
    <div className="ps-page-shell">
      {/* Page Title & 3-Level Breadcrumb */}
      <div className="ps-page-top">
        <div>
          <h1 className="ps-page-title">Users</h1>
          <nav className="ps-breadcrumb" aria-label="Breadcrumb">
            <button type="button" onClick={() => navigate('/admin/overview')}>
              Dashboard
            </button>
            <span>/</span>
            <button type="button" onClick={() => navigate('/admin/users')}>
              Manage Users
            </button>
            <span>/</span>
            <span>{fullName}</span>
          </nav>
        </div>
      </div>

      <ApiAlert error={error} onRetry={loadAll} />

      {/* Employee Identity Banner */}
      <div className="ps-adm-user-banner">
        <div className="ps-adm-user-id-left">
          <div className="ps-adm-user-avatar" aria-hidden="true">
            {(userDetail.first_name || 'U').charAt(0).toUpperCase()}
          </div>
          <div>
            <div className="ps-adm-user-name-row">
              <h2>{fullName}</h2>
              <span className={`ps-status-pill ${isVerified ? 'success' : 'pending'}`}>
                {isVerified ? 'Verified' : 'Pending'}
              </span>
            </div>
            <div className="ps-adm-user-meta-row">
              <strong>{userDetail.email}</strong>
              <span>Country: {countryDisplay}</span>
              <span>Joined: {formatIsoJoinDate(userDetail.created_at)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* 4-Column Soft-Blue KPI Strip */}
      <section className="ps-wd-kpi-grid" aria-label="Employee Financial Summary">
        <div className="ps-wd-kpi-card">
          <div className="ps-kpi-card-top">
            <span>Active Wallet</span>
            <span className="ps-kpi-chevron">&rsaquo;</span>
          </div>
          <div className="ps-wd-kpi-val">{wallets.length}</div>
          <div className="ps-wd-kpi-sub">
            Cumulative balance: NGN {formatNairaFromKobo(cumulativeWalletKobo.toString()).replace('₦', '')}
          </div>
        </div>

        <div className="ps-wd-kpi-card">
          <div className="ps-kpi-card-top">
            <span>Saved Beneficiaries</span>
            <span className="ps-kpi-chevron">&rsaquo;</span>
          </div>
          <div className="ps-wd-kpi-val">{beneficiaries.length}</div>
          <div className="ps-wd-kpi-sub">
            Across {Math.max(1, uniqueBenCategories)} {uniqueBenCategories === 1 ? 'category' : 'categories'}
          </div>
        </div>

        <div className="ps-wd-kpi-card">
          <div className="ps-kpi-card-top">
            <span>Active Split Rule</span>
            <span className="ps-kpi-chevron">&rsaquo;</span>
          </div>
          <div className="ps-wd-kpi-val">{activeRules.length}</div>
        </div>

        <div className="ps-wd-kpi-card">
          <div className="ps-kpi-card-top">
            <span>Expected Salary Date</span>
            <span className="ps-kpi-chevron">&rsaquo;</span>
          </div>
          <div className="ps-wd-kpi-val" style={{ fontSize: '1.35rem' }}>
            {userDetail.expected_salary_day
              ? `${formatOrdinalDayShort(userDetail.expected_salary_day)} of month`
              : 'Not set'}
          </div>
        </div>
      </section>

      {/* 5-Tab Segmented Navigation Strip */}
      <div className="ps-adm-subtab-strip" role="tablist" aria-label="Employee inspection tabs">
        {[
          ['transactions', 'Transactions'],
          ['split', 'Split'],
          ['wallets', 'Wallets'],
          ['beneficiary', 'Beneficiary'],
          ['profile', 'Profile & Verification'],
        ].map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            className={`ps-adm-subtab${activeTab === key ? ' active' : ''}`}
            onClick={() => setActiveTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Main Content Container */}
      <div className="ps-dest-container ps-adm-outer-wrap">
        {activeTab === 'transactions' && (
          <section className="ps-panel" aria-label="Financial Activity">
            <div className="ps-panel-head" style={{ gap: '12px', flexWrap: 'wrap' }}>
              <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.05rem' }}>
                Financial Activity
              </h2>

              <div className="ps-panel-controls">
                <div className="ps-search-box" style={{ width: 200 }}>
                  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                    <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                  </svg>
                  <input
                    type="search"
                    placeholder="Search"
                    style={{ width: '100%' }}
                    value={txSearch}
                    onChange={(e) => {
                      setTxSearch(e.target.value);
                      setTxPage(1);
                    }}
                  />
                </div>

                <div className="ps-filter-pills" role="group" aria-label="Filter financial activity">
                  {[
                    ['ALL', 'All'],
                    ['WALLET', 'Wallet'],
                    ['BENEFICIARY', 'Beneficiary'],
                  ].map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`ps-filter-pill${txFilter === val ? ' active' : ''}`}
                      onClick={() => {
                        setTxFilter(val);
                        setTxPage(1);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {pagedActivity.length === 0 ? (
              <EmptyState
                title="No financial activity yet"
                description="Salary credits and split execution allocations for this employee appear here."
              />
            ) : (
              <div className="desktop-table-wrap">
                <table className="ps-figma-table ps-adm-users-table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>
                        <input
                          type="checkbox"
                          aria-label="Select all activity entries"
                          checked={allActivityChecked}
                          onChange={toggleAllActivity}
                        />
                      </th>
                      <th>Reference</th>
                      <th>Destination</th>
                      <th>Category</th>
                      <th>Date</th>
                      <th>Status</th>
                      <th>Amount</th>
                      <th style={{ width: 28 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {pagedActivity.map((row) => {
                      const isSuccess =
                        row.status === 'SUCCESS' ||
                        row.status === 'COMPLETED' ||
                        row.status === 'PROCESSED';
                      const iconTone = row.isInflow
                        ? 'salary'
                        : row.kind === 'WALLET'
                        ? 'wallet'
                        : 'beneficiary';
                      const amountClass = row.isInflow
                        ? 'ps-tx-amt-inflow'
                        : row.kind === 'WALLET'
                        ? 'ps-tx-amt-wallet'
                        : 'ps-tx-amt-outflow';

                      return (
                        <tr key={row.id}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Select ${row.reference}`}
                              checked={Boolean(selectedActivityRows[row.id])}
                              onChange={(e) =>
                                setSelectedActivityRows((prev) => ({
                                  ...prev,
                                  [row.id]: e.target.checked,
                                }))
                              }
                            />
                          </td>
                          <td className="mono" style={{ fontSize: '0.78rem', color: '#111827' }}>
                            {row.reference}
                          </td>
                          <td>
                            <div className="ps-row-dest">
                              <span className={`ps-tx-badge-icon ${iconTone}`} aria-hidden="true">
                                {row.isInflow ? (
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                                    <path
                                      d="M12 3a9 9 0 1 1-9 9"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                    />
                                    <path
                                      d="M14.5 9.5H19.5V4.5M14.5 9.5L20.5 3.5"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </svg>
                                ) : (
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                                    <path
                                      d="M12 3a9 9 0 1 0 9 9"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                    />
                                    <path
                                      d="M15.5 3.5H20.5V8.5M20.5 3.5L14.5 9.5"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </svg>
                                )}
                              </span>
                              <span style={{ fontSize: '0.8rem', fontWeight: 500, color: '#111827' }}>
                                {row.destination}
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className="ps-cat-pill">{row.category}</span>
                          </td>
                          <td style={{ fontSize: '0.78rem', color: '#111827', whiteSpace: 'nowrap' }}>
                            {formatJoinDateWithTime(row.date)}
                          </td>
                          <td>
                            <span className={`ps-status-pill ${isSuccess ? 'success' : 'pending'}`}>
                              {isSuccess ? 'Success' : row.status}
                            </span>
                          </td>
                          <td>
                            <strong className={amountClass}>
                              {row.isInflow ? '' : '-'}
                              {formatNairaFromKobo(row.amountKobo)}
                            </strong>
                          </td>
                          <td style={{ textAlign: 'right', color: '#9ca3af' }}>&rsaquo;</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="ps-table-footer">
              <span className="muted text-xs">
                Showing {pagedActivity.length} of {filteredActivity.length} activity entries
              </span>

              <div className="ps-pagination-row" aria-label="Pagination">
                <button
                  type="button"
                  className="ps-page-arrow"
                  disabled={safeTxPage <= 1}
                  onClick={() => setTxPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                >
                  &lsaquo;
                </button>

                {Array.from({ length: txTotalPages }, (_, i) => i + 1).map((pageNum) => (
                  <button
                    key={pageNum}
                    type="button"
                    className={`ps-page-num${safeTxPage === pageNum ? ' active' : ''}`}
                    onClick={() => setTxPage(pageNum)}
                  >
                    {pageNum}
                  </button>
                ))}

                <button
                  type="button"
                  className="ps-page-arrow"
                  disabled={safeTxPage >= txTotalPages}
                  onClick={() => setTxPage((p) => Math.min(txTotalPages, p + 1))}
                  aria-label="Next page"
                >
                  &rsaquo;
                </button>
              </div>
            </div>
          </section>
        )}

        {activeTab === 'split' && (() => {
          const now = new Date();
          const curYear = now.getFullYear();
          const curMonth = now.getMonth();

          const monthlyByTarget = {};
          executionItems.forEach((it) => {
            if (!it.target_id) return;
            const d = new Date(it.executed_at || 0);
            if (d.getFullYear() === curYear && d.getMonth() === curMonth) {
              const prev = monthlyByTarget[it.target_id] || 0n;
              monthlyByTarget[it.target_id] = prev + parseKobo(it.allocated_amount_kobo || '0');
            }
          });

          const filteredRules = rules.filter((r) => {
            const effStatus = (r.effective_operational_status || r.status || '').toUpperCase();
            if (splitFilter === 'ACTIVE' && effStatus !== 'ACTIVE') return false;
            if (splitFilter === 'PAUSED' && effStatus === 'ACTIVE') return false;
            if (splitSearch.trim()) {
              const q = splitSearch.toLowerCase();
              const targetObj =
                r.target_type === 'WALLET'
                  ? walletLookup[r.target_id]
                  : benLookup[r.target_id];
              const destStr =
                r.target_type === 'WALLET'
                  ? `${targetObj?.name || ''} (wallet)`
                  : `${targetObj?.name || targetObj?.account_name || ''} (${targetObj?.bank_name || ''})`;
              return `${r.name || ''} ${destStr}`.toLowerCase().includes(q);
            }
            return true;
          });

          const allSplitChecked =
            filteredRules.length > 0 &&
            filteredRules.every((r) => Boolean(selectedSplitRows[r.id]));

          const toggleAllSplit = () => {
            if (allSplitChecked) {
              setSelectedSplitRows({});
            } else {
              const next = {};
              filteredRules.forEach((r) => {
                next[r.id] = true;
              });
              setSelectedSplitRows(next);
            }
          };

          return (
            <section className="ps-panel" aria-label="All Split Rules">
              <div className="ps-panel-head" style={{ gap: '12px', flexWrap: 'wrap' }}>
                <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.05rem' }}>
                  All Split Rules
                </h2>

                <div className="ps-panel-controls">
                  <div className="ps-search-box" style={{ width: 200 }}>
                    <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                      <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                      <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                    </svg>
                    <input
                      type="search"
                      placeholder="Search"
                      style={{ width: '100%' }}
                      value={splitSearch}
                      onChange={(e) => setSplitSearch(e.target.value)}
                    />
                  </div>

                  <div className="ps-filter-pills" role="group" aria-label="Filter split rules">
                    {[
                      ['ALL', 'All'],
                      ['ACTIVE', 'Active'],
                      ['PAUSED', 'Paused'],
                    ].map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`ps-filter-pill${splitFilter === val ? ' active' : ''}`}
                        onClick={() => setSplitFilter(val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredRules.length === 0 ? (
                <EmptyState
                  title="No split rules matching filters"
                  description="Configured salary partition rules for this employee appear here."
                />
              ) : (
                <div className="desktop-table-wrap">
                  <table className="ps-figma-table ps-adm-users-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>
                          <input
                            type="checkbox"
                            aria-label="Select all split rules"
                            checked={allSplitChecked}
                            onChange={toggleAllSplit}
                          />
                        </th>
                        <th>Rule Name</th>
                        <th>Destination</th>
                        <th>Method</th>
                        <th>Date Created</th>
                        <th>Allocated This Month</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRules.map((r) => {
                        const isWallet = r.target_type === 'WALLET';
                        const targetObj = isWallet
                          ? walletLookup[r.target_id]
                          : benLookup[r.target_id];
                        const destLabel = isWallet
                          ? `${targetObj?.name || 'Savings'} (wallet)`
                          : `${targetObj?.name || targetObj?.account_name || 'Beneficiary'}${
                              targetObj?.bank_name ? ` (${targetObj.bank_name})` : ''
                            }`;
                        const monthAllocKobo = (monthlyByTarget[r.target_id] || 0n).toString();

                        return (
                          <tr key={r.id}>
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Select ${r.name}`}
                                checked={Boolean(selectedSplitRows[r.id])}
                                onChange={(e) =>
                                  setSelectedSplitRows((prev) => ({
                                    ...prev,
                                    [r.id]: e.target.checked,
                                  }))
                                }
                              />
                            </td>
                            <td style={{ fontSize: '0.8rem', fontWeight: 500, color: '#0B121E' }}>
                              {r.name}
                            </td>
                            <td style={{ fontSize: '0.8rem', color: '#111827' }}>
                              {destLabel}
                            </td>
                            <td style={{ fontSize: '0.8rem', color: '#111827' }}>
                              {r.allocation_type === 'FIXED'
                                ? formatNairaFromKobo(r.fixed_amount_kobo)
                                : formatPercentFromBps(r.percentage_bps)}
                            </td>
                            <td style={{ fontSize: '0.78rem', color: '#111827', whiteSpace: 'nowrap' }}>
                              {formatJoinDateWithTime(r.created_at)}
                            </td>
                            <td>
                              <strong style={{ fontSize: '0.82rem', color: '#0B121E' }}>
                                {formatNairaFromKobo(monthAllocKobo)}
                              </strong>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="ps-table-footer">
                <span className="muted text-xs">
                  Showing {filteredRules.length} of {rules.length} activity entries
                </span>
              </div>
            </section>
          );
        })()}

        {activeTab === 'wallets' && (() => {
          const CARD_THEMES = [
            { bg: '#F3FBF4', border: '#E4F5E6', badge: '#16A34A' },
            { bg: '#FDF5F3', border: '#F9E6E2', badge: '#EF4444' },
            { bg: '#F7F3FD', border: '#ECE4FA', badge: '#7C3AED' },
          ];

          const walletActivityRows = executionItems
            .filter((it) => it.kind === 'WALLET')
            .map((it) => ({
              ...it,
              direction: it.isInflow ? 'IN' : 'OUT',
            }));

          const filteredWalletRows = walletActivityRows.filter((row) => {
            if (walletActFilter === 'IN' && row.direction !== 'IN') return false;
            if (walletActFilter === 'OUT' && row.direction !== 'OUT') return false;
            if (walletActSearch.trim()) {
              const q = walletActSearch.toLowerCase();
              return `${row.reference} ${row.destination} ${row.category}`.toLowerCase().includes(q);
            }
            return true;
          });

          const wPageSize = 10;
          const wTotalPages = Math.max(1, Math.ceil(filteredWalletRows.length / wPageSize));
          const safeWPage = Math.min(walletActPage, wTotalPages);
          const pagedWalletRows = filteredWalletRows.slice(
            (safeWPage - 1) * wPageSize,
            safeWPage * wPageSize
          );

          const allWalletRowsChecked =
            pagedWalletRows.length > 0 &&
            pagedWalletRows.every((r) => Boolean(selectedWalletActRows[r.id]));

          const toggleAllWalletRows = () => {
            if (allWalletRowsChecked) {
              setSelectedWalletActRows({});
            } else {
              const next = {};
              pagedWalletRows.forEach((r) => {
                next[r.id] = true;
              });
              setSelectedWalletActRows(next);
            }
          };

          return (
            <div className="stack-md">
              {/* 3-Column Tinted Goal Wallet Cards */}
              {wallets.length === 0 ? (
                <section className="ps-panel">
                  <EmptyState
                    title="No wallets created yet"
                    description="User savings goal wallets appear here."
                  />
                </section>
              ) : (
                <div className="ps-adm-wallet-grid">
                  {wallets.map((w, idx) => {
                    const theme = CARD_THEMES[idx % CARD_THEMES.length];
                    const balNum = Number(parseKobo(w.balance_kobo || '0'));
                    const targetNum = Number(parseKobo(w.target_amount_kobo || '0'));
                    const pct =
                      targetNum > 0
                        ? Math.min(100, Math.round((balNum / targetNum) * 100))
                        : balNum > 0
                        ? 30
                        : 0;

                    return (
                      <div
                        key={w.id}
                        className="ps-adm-wallet-card"
                        style={{
                          background: theme.bg,
                          borderColor: theme.border,
                        }}
                      >
                        <div className="ps-adm-wallet-head">
                          <div className="ps-adm-wallet-title-group">
                            <span
                              className="ps-adm-wallet-icon"
                              style={{ background: theme.badge }}
                              aria-hidden="true"
                            >
                              {idx % 3 === 0 ? (
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                                  <path
                                    d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5Z"
                                    fill="currentColor"
                                  />
                                </svg>
                              ) : idx % 3 === 1 ? (
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                                  <rect x="3" y="4" width="18" height="16" rx="3" stroke="currentColor" strokeWidth="1.9" />
                                  <path d="M6 12h3l2-4 2 8 2-4h3" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                                </svg>
                              ) : (
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                                  <path d="M6 8h12l1 12H5L6 8Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
                                  <path d="M9 8V6a3 3 0 0 1 6 0v2" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
                                </svg>
                              )}
                            </span>
                            <div>
                              <strong className="ps-adm-wallet-name">{w.name}</strong>
                              <span className="ps-adm-wallet-cat">{w.category || 'Savings'}</span>
                            </div>
                          </div>

                          <div className="ps-adm-wallet-bal">
                            {formatNairaFromKobo(w.balance_kobo || '0')}
                          </div>
                        </div>

                        <div className="ps-adm-wallet-progress-wrap">
                          <div className="ps-adm-wallet-progress-meta">
                            <span>
                              Target: {formatNairaFromKobo(w.target_amount_kobo || '0')}
                            </span>
                            <strong>{pct}%</strong>
                          </div>
                          <div className="ps-adm-striped-track">
                            <div
                              className="ps-adm-striped-fill"
                              style={{ width: `${Math.max(6, pct)}%` }}
                            >
                              <span className="ps-adm-striped-knob" />
                            </div>
                          </div>
                        </div>

                        <div className="ps-adm-wallet-foot">
                          Created: {formatShortJoinDate(w.created_at).replace(',', '')}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* All Wallet Activity Table Panel */}
              <section className="ps-panel" aria-label="All Wallet Activity">
                <div className="ps-panel-head" style={{ gap: '12px', flexWrap: 'wrap' }}>
                  <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.05rem' }}>
                    All Wallet Activity
                  </h2>

                  <div className="ps-panel-controls">
                    <div className="ps-search-box" style={{ width: 200 }}>
                      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                        <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                        <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                      </svg>
                      <input
                        type="search"
                        placeholder="Search"
                        style={{ width: '100%' }}
                        value={walletActSearch}
                        onChange={(e) => {
                          setWalletActSearch(e.target.value);
                          setWalletActPage(1);
                        }}
                      />
                    </div>

                    <div className="ps-filter-pills" role="group" aria-label="Filter wallet activity">
                      {[
                        ['ALL', 'All'],
                        ['IN', 'Money in'],
                        ['OUT', 'Money out'],
                      ].map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          className={`ps-filter-pill${walletActFilter === val ? ' active' : ''}`}
                          onClick={() => {
                            setWalletActFilter(val);
                            setWalletActPage(1);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {pagedWalletRows.length === 0 ? (
                  <EmptyState
                    title="No wallet activity yet"
                    description="Wallet allocations and deposits for this employee appear here."
                  />
                ) : (
                  <div className="desktop-table-wrap">
                    <table className="ps-figma-table ps-adm-users-table">
                      <thead>
                        <tr>
                          <th style={{ width: 34 }}>
                            <input
                              type="checkbox"
                              aria-label="Select all wallet activity"
                              checked={allWalletRowsChecked}
                              onChange={toggleAllWalletRows}
                            />
                          </th>
                          <th>Reference</th>
                          <th>Destination</th>
                          <th>Category</th>
                          <th>Date</th>
                          <th>Status</th>
                          <th>Amount</th>
                          <th style={{ width: 28 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {pagedWalletRows.map((row) => {
                          const isSuccess =
                            row.status === 'SUCCESS' ||
                            row.status === 'COMPLETED' ||
                            row.status === 'PROCESSED';

                          return (
                            <tr key={row.id}>
                              <td>
                                <input
                                  type="checkbox"
                                  aria-label={`Select ${row.reference}`}
                                  checked={Boolean(selectedWalletActRows[row.id])}
                                  onChange={(e) =>
                                    setSelectedWalletActRows((prev) => ({
                                      ...prev,
                                      [row.id]: e.target.checked,
                                    }))
                                  }
                                />
                              </td>
                              <td className="mono" style={{ fontSize: '0.78rem', color: '#111827' }}>
                                {row.reference}
                              </td>
                              <td>
                                <div className="ps-row-dest">
                                  <span
                                    className={`ps-tx-badge-icon ${row.isInflow ? 'salary' : 'wallet'}`}
                                    aria-hidden="true"
                                  >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                                      <path
                                        d="M12 3a9 9 0 1 0 9 9"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                      />
                                      <path
                                        d="M15.5 3.5H20.5V8.5M20.5 3.5L14.5 9.5"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      />
                                    </svg>
                                  </span>
                                  <span style={{ fontSize: '0.8rem', fontWeight: 500, color: '#111827' }}>
                                    {row.destination}
                                  </span>
                                </div>
                              </td>
                              <td>
                                <span className="ps-cat-pill">{row.category}</span>
                              </td>
                              <td style={{ fontSize: '0.78rem', color: '#111827', whiteSpace: 'nowrap' }}>
                                {formatJoinDateWithTime(row.date)}
                              </td>
                              <td>
                                <span className={`ps-status-pill ${isSuccess ? 'success' : 'pending'}`}>
                                  {isSuccess ? 'Success' : row.status}
                                </span>
                              </td>
                              <td>
                                <strong className={row.isInflow ? 'ps-tx-amt-inflow' : 'ps-tx-amt-wallet'}>
                                  {row.isInflow ? '' : '-'}
                                  {formatNairaFromKobo(row.amountKobo)}
                                </strong>
                              </td>
                              <td style={{ textAlign: 'right', color: '#9ca3af' }}>&rsaquo;</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="ps-table-footer">
                  <span className="muted text-xs">
                    Showing {pagedWalletRows.length} of {filteredWalletRows.length} activity entries
                  </span>

                  <div className="ps-pagination-row" aria-label="Pagination">
                    <button
                      type="button"
                      className="ps-page-arrow"
                      disabled={safeWPage <= 1}
                      onClick={() => setWalletActPage((p) => Math.max(1, p - 1))}
                      aria-label="Previous page"
                    >
                      &lsaquo;
                    </button>

                    {Array.from({ length: wTotalPages }, (_, i) => i + 1).map((pageNum) => (
                      <button
                        key={pageNum}
                        type="button"
                        className={`ps-page-num${safeWPage === pageNum ? ' active' : ''}`}
                        onClick={() => setWalletActPage(pageNum)}
                      >
                        {pageNum}
                      </button>
                    ))}

                    <button
                      type="button"
                      className="ps-page-arrow"
                      disabled={safeWPage >= wTotalPages}
                      onClick={() => setWalletActPage((p) => Math.min(wTotalPages, p + 1))}
                      aria-label="Next page"
                    >
                      &rsaquo;
                    </button>
                  </div>
                </div>
              </section>
            </div>
          );
        })()}

        {activeTab === 'beneficiary' && (() => {
          const ruleByBenId = {};
          rules.forEach((r) => {
            if (r.target_type === 'BENEFICIARY' && r.target_id) {
              ruleByBenId[r.target_id] = r;
            }
          });

          const getNextSplitLabel = () => {
            const day = Number(userDetail.expected_salary_day || 25);
            const now = new Date();
            let year = now.getFullYear();
            let month = now.getMonth();
            if (now.getDate() > day) {
              month += 1;
              if (month > 11) {
                month = 0;
                year += 1;
              }
            }
            const nextDate = new Date(year, month, day);
            const monthShort = nextDate.toLocaleDateString('en-US', { month: 'short' });
            return `${monthShort} ${formatOrdinalDayShort(day)}`;
          };

          const nextSplitDisplay = getNextSplitLabel();

          const filteredBeneficiaries = beneficiaries.filter((b) => {
            const linkedRule = ruleByBenId[b.id];
            const isActive = linkedRule
              ? (linkedRule.effective_operational_status || linkedRule.status || 'ACTIVE').toUpperCase() === 'ACTIVE'
              : b.is_active !== false;
            if (benFilter === 'ACTIVE' && !isActive) return false;
            if (benFilter === 'PAUSED' && isActive) return false;
            if (benSearch.trim()) {
              const q = benSearch.toLowerCase();
              return `${b.name || ''} ${b.account_name || ''} ${b.bank_name || ''} ${b.category || ''}`
                .toLowerCase()
                .includes(q);
            }
            return true;
          });

          const allBenChecked =
            filteredBeneficiaries.length > 0 &&
            filteredBeneficiaries.every((b) => Boolean(selectedBenRows[b.id]));

          const toggleAllBen = () => {
            if (allBenChecked) {
              setSelectedBenRows({});
            } else {
              const next = {};
              filteredBeneficiaries.forEach((b) => {
                next[b.id] = true;
              });
              setSelectedBenRows(next);
            }
          };

          return (
            <section className="ps-panel" aria-label="All Beneficiary">
              <div className="ps-panel-head" style={{ gap: '12px', flexWrap: 'wrap' }}>
                <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.05rem' }}>
                  All Beneficiary
                </h2>

                <div className="ps-panel-controls">
                  <div className="ps-search-box" style={{ width: 200 }}>
                    <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                      <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                      <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                    </svg>
                    <input
                      type="search"
                      placeholder="Search"
                      style={{ width: '100%' }}
                      value={benSearch}
                      onChange={(e) => setBenSearch(e.target.value)}
                    />
                  </div>

                  <div className="ps-filter-pills" role="group" aria-label="Filter beneficiaries">
                    {[
                      ['ALL', 'All'],
                      ['ACTIVE', 'Active'],
                      ['PAUSED', 'Paused'],
                    ].map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`ps-filter-pill${benFilter === val ? ' active' : ''}`}
                        onClick={() => setBenFilter(val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredBeneficiaries.length === 0 ? (
                <EmptyState
                  title="No beneficiaries saved"
                  description="User-configured external bank recipients appear here."
                />
              ) : (
                <div className="desktop-table-wrap">
                  <table className="ps-figma-table ps-adm-users-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>
                          <input
                            type="checkbox"
                            aria-label="Select all beneficiaries"
                            checked={allBenChecked}
                            onChange={toggleAllBen}
                          />
                        </th>
                        <th>Recipient / Entity</th>
                        <th>Bank Name</th>
                        <th>Account Number</th>
                        <th>Category</th>
                        <th>Next split</th>
                        <th style={{ textAlign: 'right' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredBeneficiaries.map((b) => {
                        const rawMask = b.account_number_masked || '*****4857';
                        const shortMask = rawMask.length > 9 ? `*****${rawMask.slice(-4)}` : rawMask;
                        return (
                          <tr key={b.id}>
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Select ${b.name}`}
                                checked={Boolean(selectedBenRows[b.id])}
                                onChange={(e) =>
                                  setSelectedBenRows((prev) => ({
                                    ...prev,
                                    [b.id]: e.target.checked,
                                  }))
                                }
                              />
                            </td>
                            <td style={{ fontSize: '0.8rem', fontWeight: 500, color: '#0B121E' }}>
                              {b.name || b.account_name}
                            </td>
                            <td style={{ fontSize: '0.8rem', color: '#111827' }}>
                              {b.bank_name}
                            </td>
                            <td className="mono" style={{ fontSize: '0.8rem', color: '#111827' }}>
                              {shortMask}
                            </td>
                            <td>
                              <span className="ps-cat-pill">{b.category || 'Transfer'}</span>
                            </td>
                            <td>
                              <strong style={{ fontSize: '0.8rem', color: '#0B121E' }}>
                                {nextSplitDisplay}
                              </strong>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div className="ps-adm-action-cell">
                                <button
                                  type="button"
                                  className="ps-sr-icon-btn"
                                  aria-label={`Inspect ${b.name}`}
                                  onClick={() => setInspectedBen(b)}
                                >
                                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                                    <path
                                      d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12Z"
                                      stroke="currentColor"
                                      strokeWidth="1.7"
                                    />
                                    <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.7" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  className="ps-sr-icon-btn"
                                  style={{ color: '#EF4444', opacity: 0.55, cursor: 'not-allowed' }}
                                  disabled
                                  title="Read-only inspection: beneficiary deletion is disabled in Admin Console"
                                  aria-label="Beneficiary deletion disabled in Admin Console"
                                >
                                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
                                    <path
                                      d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14Z"
                                      stroke="currentColor"
                                      strokeWidth="1.7"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </svg>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="ps-table-footer">
                <span className="muted text-xs">
                  Showing {filteredBeneficiaries.length} of {beneficiaries.length} activity entries
                </span>
              </div>
            </section>
          );
        })()}

        {activeTab === 'profile' && (() => {
          const va = userDetail.virtual_account;
          const kyc = userDetail.latest_kyc;
          const submittedDate = formatIsoJoinDate(kyc?.submitted_at || userDetail.created_at);
          const idTypeLabel = kyc?.id_type || 'BVN';
          const maskedId = kyc?.id_number_masked || '*******4821';
          const maskedPhone = userDetail.phone || '+234 803 ••• 1928';

          return (
            <div className="ps-adm-profile-grid">
              {/* Left Column: Account Details + Other Details */}
              <section className="ps-panel ps-adm-profile-left" aria-label="Account and Other Details">
                <div className="stack-xs">
                  <h2 className="ps-panel-title" style={{ margin: '0 0 10px', fontSize: '1.02rem' }}>
                    Account Details
                  </h2>
                  <div className="ps-adm-detail-box">
                    <div className="ps-adm-detail-top">
                      <div>
                        <span className="ps-adm-detail-label">Account Number:</span>
                        <div className="ps-adm-acct-num">
                          {va?.account_number || 'Not provisioned'}
                        </div>
                      </div>
                      {va?.account_number && (
                        <button
                          type="button"
                          className="ps-sr-icon-btn"
                          title={copiedVa ? 'Copied' : 'Copy account number'}
                          aria-label="Copy account number"
                          onClick={() => {
                            navigator.clipboard?.writeText(va.account_number);
                            setCopiedVa(true);
                            setTimeout(() => setCopiedVa(false), 1800);
                          }}
                        >
                          {copiedVa ? (
                            <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                              <path
                                d="M4.5 10.5 8 14l7.5-8"
                                stroke="#16A34A"
                                strokeWidth="1.9"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          ) : (
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                              <rect x="9" y="9" width="11" height="11" rx="2" fill="currentColor" />
                              <path
                                d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"
                                stroke="currentColor"
                                strokeWidth="1.8"
                                strokeLinecap="round"
                              />
                            </svg>
                          )}
                        </button>
                      )}
                    </div>

                    <div className="ps-adm-detail-item">
                      <span className="ps-adm-detail-label">Account Name:</span>
                      <strong className="ps-adm-detail-val">{fullName}</strong>
                    </div>

                    <div className="ps-adm-detail-item">
                      <span className="ps-adm-detail-label">Bank Name:</span>
                      <strong className="ps-adm-detail-val">
                        {va?.bank_name ? `${va.bank_name} / PaySplit` : 'Providus Bank / PaySplit'}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="stack-xs" style={{ marginTop: 18 }}>
                  <h2 className="ps-panel-title" style={{ margin: '0 0 10px', fontSize: '1.02rem' }}>
                    Other Details
                  </h2>
                  <div className="ps-adm-detail-box">
                    <div className="ps-adm-detail-item">
                      <span className="ps-adm-detail-label">Total Confirmed Salary:</span>
                      <strong className="ps-adm-detail-val">
                        {formatNairaFromKobo(totalConfirmedPaidKobo)}
                      </strong>
                    </div>

                    <div className="ps-adm-detail-item">
                      <span className="ps-adm-detail-label">Phone Number:</span>
                      <strong className="ps-adm-detail-val">{maskedPhone}</strong>
                    </div>

                    <div className="ps-adm-detail-item">
                      <span className="ps-adm-detail-label">Government ID / BVN / NIN:</span>
                      <strong className="ps-adm-detail-val mono">{maskedId}</strong>
                    </div>
                  </div>
                </div>
              </section>

              {/* Right Column: KYC Verification Checklist */}
              <section className="ps-panel ps-adm-profile-right" aria-label="KYC Verification Checklist">
                <h2 className="ps-panel-title" style={{ margin: '0 0 14px', fontSize: '1.02rem' }}>
                  KYC Verification Checklist:
                </h2>

                <div className="ps-adm-kyc-list">
                  <div className="ps-adm-kyc-row">
                    <div>
                      <strong className="ps-adm-kyc-title">Biometric Selfie</strong>
                      <div className="ps-adm-kyc-sub">Submitted: {submittedDate}</div>
                    </div>
                    <div className="ps-adm-kyc-right">
                      <span className={`ps-status-pill ${isVerified ? 'success' : 'pending'}`}>
                        {isVerified ? 'Approved' : userDetail.kyc_status || 'Pending'}
                      </span>
                      <span className="ps-adm-kyc-by">by: Automated Liveness AI</span>
                    </div>
                  </div>

                  <div className="ps-adm-kyc-row">
                    <div>
                      <strong className="ps-adm-kyc-title">{idTypeLabel}</strong>
                      <div className="ps-adm-kyc-sub">Submitted: {submittedDate}</div>
                    </div>
                    <div className="ps-adm-kyc-right">
                      <span className={`ps-status-pill ${isVerified ? 'success' : 'pending'}`}>
                        {isVerified ? 'Approved' : userDetail.kyc_status || 'Pending'}
                      </span>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          );
        })()}
      </div>

      <Modal
        open={Boolean(inspectedBen)}
        title="Beneficiary Details"
        onClose={() => setInspectedBen(null)}
      >
        {inspectedBen && (
          <div className="stack-xs text-sm">
            <div className="row-between">
              <span className="muted">Recipient / Entity</span>
              <strong>{inspectedBen.name}</strong>
            </div>
            <div className="row-between">
              <span className="muted">Account Name</span>
              <span>{inspectedBen.account_name}</span>
            </div>
            <div className="row-between">
              <span className="muted">Bank Name</span>
              <span>{inspectedBen.bank_name}</span>
            </div>
            <div className="row-between">
              <span className="muted">Account Number</span>
              <span className="mono">{inspectedBen.account_number_masked}</span>
            </div>
            <div className="row-between">
              <span className="muted">Category</span>
              <span className="ps-cat-pill">{inspectedBen.category || 'Transfer'}</span>
            </div>
          </div>
        )}
      </Modal>

      <AdminPayInModal
        targetUser={userDetail}
        open={payinOpen}
        onClose={() => setPayinOpen(false)}
        onCompleted={loadAll}
      />
    </div>
  );
}

function splitPhoneParts(rawPhone) {
  const cleaned = String(rawPhone || '').trim();
  if (!cleaned) return { code: '+234', number: '' };
  const match = cleaned.match(/^(\+\d{1,4})\s*(.*)$/);
  if (match) return { code: match[1], number: match[2] };
  return { code: '+234', number: cleaned };
}

export function AdminSettingsPage({ navigate }) {
  const { adminSession, setAdminSession, logoutAdmin } = useAuth();
  const initialPhone = splitPhoneParts(adminSession?.phone);
  const [profile, setProfile] = useState({
    first_name: adminSession?.firstName || 'Marcus',
    last_name: adminSession?.lastName || 'Vance',
    phone_code: initialPhone.code,
    phone_number: initialPhone.number,
  });
  const [pwdForm, setPwdForm] = useState({
    current_password: '',
    new_password: '',
    confirm_password: '',
  });
  const [lastPwdUpdated, setLastPwdUpdated] = useState('24.04.2024');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      const combinedPhone = profile.phone_number.trim()
        ? `${profile.phone_code} ${profile.phone_number.trim()}`
        : undefined;
      const updated = await adminService.updateProfile({
        first_name: profile.first_name.trim(),
        last_name: profile.last_name.trim(),
        phone: combinedPhone,
      });
      setAdminSession((prev) => ({
        ...prev,
        firstName: updated.first_name,
        lastName: updated.last_name,
        email: updated.email,
        phone: updated.phone,
        adminTier: updated.admin_tier,
      }));
      setNotice('Personal details saved.');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (pwdForm.new_password !== pwdForm.confirm_password) {
      setError({ message: 'New passwords do not match.' });
      return;
    }
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      await adminService.changePassword(pwdForm);
      setPwdForm({ current_password: '', new_password: '', confirm_password: '' });
      const now = new Date();
      const dd = String(now.getDate()).padStart(2, '0');
      const mm = String(now.getMonth() + 1).padStart(2, '0');
      setLastPwdUpdated(`${dd}.${mm}.${now.getFullYear()}`);
      setNotice('Admin password changed cleanly.');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    await logoutAdmin();
    navigate('/admin/login');
  };

  const fullName = `${profile.first_name || ''} ${profile.last_name || ''}`.trim() || 'Admin';
  const tierLabel =
    adminSession?.adminTier === 'SUPER_ADMIN'
      ? 'Super Admin'
      : adminSession?.adminTier
      ? adminSession.adminTier.replace(/_/g, ' ')
      : 'Super Admin';
  const accountId = adminSession?.email || 'marcusvance@paysplit';
  const createdDate = formatIsoJoinDate(adminSession?.createdAt || '2025-01-15');

  return (
    <div className="ps-page-shell">
      {/* Page Title & Breadcrumb */}
      <div className="ps-page-top">
        <div>
          <h1 className="ps-page-title">Setting</h1>
          <nav className="ps-breadcrumb" aria-label="Breadcrumb">
            <button type="button" onClick={() => navigate('/admin/overview')}>
              Dashboard
            </button>
            <span>/</span>
            <span>Setting</span>
          </nav>
        </div>
      </div>

      <ApiAlert error={error} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      {/* Main Outer Container */}
      <div className="ps-dest-container ps-adm-outer-wrap">
        <div className="ps-adm-settings-grid">
          {/* Left Soft Sky-Blue Fade Admin Profile Card */}
          <aside className="ps-adm-settings-aside" aria-label="Administrator Summary">
            <div className="ps-adm-settings-avatar-row">
              <div className="ps-adm-user-avatar" style={{ width: 54, height: 54, fontSize: '1.25rem' }}>
                {(profile.first_name || 'M').charAt(0).toUpperCase()}
              </div>
              <div>
                <strong className="ps-adm-settings-name">{fullName}</strong>
                <span className="ps-adm-settings-role">{tierLabel}</span>
              </div>
            </div>

            <div className="ps-adm-settings-meta">
              <div className="row-between">
                <span className="muted">Account ID:</span>
                <strong>{accountId}</strong>
              </div>
              <div className="row-between">
                <span className="muted">Created:</span>
                <strong>{createdDate}</strong>
              </div>
            </div>

            <button
              type="button"
              className="ps-adm-outline-sky-btn ps-adm-signout-btn"
              onClick={handleSignOut}
            >
              Sign Out
            </button>
          </aside>

          {/* Right Panel: Personal Details + Security */}
          <section className="ps-panel ps-adm-settings-main" aria-label="Account Settings Forms">
            {/* Personal details */}
            <div className="stack-xs">
              <h2 className="ps-panel-title" style={{ margin: '0 0 10px', fontSize: '1.02rem' }}>
                Personal details
              </h2>

              <form onSubmit={handleSaveProfile} className="ps-adm-settings-box">
                <div className="ps-adm-form-2col">
                  <div className="ps-adm-field">
                    <label htmlFor="adm-first">First name</label>
                    <input
                      id="adm-first"
                      required
                      value={profile.first_name}
                      onChange={(e) => setProfile({ ...profile, first_name: e.target.value })}
                      placeholder="First name"
                    />
                  </div>
                  <div className="ps-adm-field">
                    <label htmlFor="adm-last">Last name</label>
                    <input
                      id="adm-last"
                      required
                      value={profile.last_name}
                      onChange={(e) => setProfile({ ...profile, last_name: e.target.value })}
                      placeholder="Last name"
                    />
                  </div>
                </div>

                <div className="ps-adm-form-2col">
                  <div className="ps-adm-field">
                    <label htmlFor="adm-email-ro">Email address</label>
                    <input id="adm-email-ro" disabled value={adminSession?.email || ''} />
                  </div>

                  <div className="ps-adm-field">
                    <label htmlFor="adm-phone">Phone Number</label>
                    <div className="ps-adm-phone-group">
                      <select
                        aria-label="Country dialing code"
                        value={profile.phone_code}
                        onChange={(e) => setProfile({ ...profile, phone_code: e.target.value })}
                      >
                        <option value="+234">+234</option>
                        <option value="+1">+1</option>
                        <option value="+44">+44</option>
                      </select>
                      <input
                        id="adm-phone"
                        value={profile.phone_number}
                        onChange={(e) => setProfile({ ...profile, phone_number: e.target.value })}
                        placeholder="803 567 4567"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <button
                    type="submit"
                    className="ps-adm-outline-sky-btn"
                    disabled={busy}
                  >
                    Save changes
                  </button>
                </div>
              </form>
            </div>

            {/* Security */}
            <div className="stack-xs" style={{ marginTop: 22 }}>
              <h2 className="ps-panel-title" style={{ margin: '0 0 10px', fontSize: '1.02rem' }}>
                Security
              </h2>

              <form onSubmit={handleChangePassword} className="ps-adm-settings-box">
                <div>
                  <strong style={{ display: 'block', fontSize: '0.88rem', color: '#0B121E' }}>
                    Password
                  </strong>
                  <span className="muted" style={{ fontSize: '0.72rem' }}>
                    Last updated {lastPwdUpdated}
                  </span>
                </div>

                <div className="ps-adm-field">
                  <label htmlFor="adm-cur-pwd">Current Password</label>
                  <input
                    id="adm-cur-pwd"
                    type="password"
                    required
                    placeholder="Enter current password"
                    value={pwdForm.current_password}
                    onChange={(e) => setPwdForm({ ...pwdForm, current_password: e.target.value })}
                  />
                </div>

                <div className="ps-adm-form-2col">
                  <div className="ps-adm-field">
                    <label htmlFor="adm-new-pwd">New Password</label>
                    <input
                      id="adm-new-pwd"
                      type="password"
                      minLength={12}
                      required
                      placeholder="Enter new password"
                      value={pwdForm.new_password}
                      onChange={(e) => setPwdForm({ ...pwdForm, new_password: e.target.value })}
                    />
                  </div>
                  <div className="ps-adm-field">
                    <label htmlFor="adm-conf-pwd">Confirm New Password</label>
                    <input
                      id="adm-conf-pwd"
                      type="password"
                      minLength={12}
                      required
                      placeholder="Re-enter new password"
                      value={pwdForm.confirm_password}
                      onChange={(e) => setPwdForm({ ...pwdForm, confirm_password: e.target.value })}
                    />
                  </div>
                </div>

                <div>
                  <button
                    type="submit"
                    className="ps-adm-outline-sky-btn"
                    disabled={busy}
                  >
                    Change password
                  </button>
                </div>
              </form>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export function AdminOperationsPage({ initialSection = 'reconciliation' }) {
  const [section, setSection] = useState(initialSection);
  const [conflicts, setConflicts] = useState([]);
  const [outbox, setOutbox] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  const [resolveTarget, setResolveTarget] = useState(null);
  const [resolveForm, setResolveForm] = useState({
    resolution_type: 'RESOLVED_PLATFORM_WRITEOFF',
    notes: '',
    current_password: '',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cf, ob, al] = await Promise.all([
        adminService.listConflicts({ page: 1, page_size: 30 }),
        adminService.listOutbox({ page: 1, page_size: 20 }),
        adminService.listAuditLogs({ page: 1, page_size: 20 }),
      ]);
      setConflicts(cf.items || []);
      setOutbox(ob.items || []);
      setAuditLogs(al.items || []);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleRunRecon = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await adminService.runReconciliation();
      setNotice(
        `Reconciliation sweep finished: checked=${res.checked}, settled=${res.settled}, reversed=${res.reversed}, conflicts_opened=${res.conflicts_opened}.`
      );
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async (e) => {
    e.preventDefault();
    if (!resolveTarget) return;
    setBusy(true);
    setError(null);
    try {
      await adminService.resolveConflict(resolveTarget.id, resolveForm);
      setResolveTarget(null);
      setResolveForm({ resolution_type: 'RESOLVED_PLATFORM_WRITEOFF', notes: '', current_password: '' });
      setNotice('Reconciliation conflict resolved with compensating ledger journal.');
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleReplay = async (jobId) => {
    setBusy(true);
    setError(null);
    try {
      await adminService.replayOutbox(jobId);
      setNotice('Dead-letter job reset to PENDING for safe fenced replay.');
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingBlock label="Loading operations console..." />;

  return (
    <div className="stack-md">
      <div className="row-between">
        <div>
          <h1>Admin Operations & Reconciliation</h1>
          <p className="muted text-sm">
            Resolve uncertain bank transfers (`FINANCE_ADMIN` + password), replay fenced DLQ jobs, and inspect audit logs.
          </p>
        </div>
        <UiButton variant="primary" withArrow disabled={busy} onClick={handleRunRecon}>
          {busy ? 'Running Sweep...' : 'Run Reconciliation Sweep'}
        </UiButton>
      </div>

      <ApiAlert error={error} onRetry={loadAll} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      <div className="subtab-bar">
        <button
          type="button"
          className={`subtab-btn${section === 'reconciliation' ? ' active' : ''}`}
          onClick={() => setSection('reconciliation')}
        >
          Reconciliation Conflicts ({conflicts.length})
        </button>
        <button
          type="button"
          className={`subtab-btn${section === 'audit' ? ' active' : ''}`}
          onClick={() => setSection('audit')}
        >
          Outbox DLQ & Audit Trail
        </button>
      </div>

      {section === 'reconciliation' ? (
        conflicts.length === 0 ? (
          <EmptyState
            title="No reconciliation conflicts"
            description="Pending or uncertain payouts and chargeback shortfalls needing manual resolution will appear here."
          />
        ) : (
          <div className="stack-sm">
            {conflicts.map((c) => (
              <div key={c.id} className="card row-between">
                <div className="stack-xs">
                  <div className="row-gap">
                    <strong>{c.conflict_type}</strong>
                    <StatusBadge status={c.status} />
                  </div>
                  <div className="text-sm mono">Amount: {formatNairaFromKobo(c.amount_kobo || '0')}</div>
                  <div className="text-xs muted">{c.notes || 'Opened automatically by webhook/reconciler'}</div>
                </div>
                {c.status === 'OPEN' && (
                  <UiButton variant="primary" size="sm" onClick={() => setResolveTarget(c)}>
                    Resolve Conflict
                  </UiButton>
                )}
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="stack-md">
          <div className="card stack-sm">
            <h2>Outbox Jobs</h2>
            {outbox.length === 0 ? (
              <EmptyState title="Outbox empty" description="Email and payout dispatch jobs appear here." />
            ) : (
              <div className="stack-xs">
                {outbox.map((job) => (
                  <div key={job.id} className="row-between text-sm card-subtle">
                    <div>
                      <strong>{job.job_type}</strong> (attempts {job.attempt_count}/{job.max_attempts}, gen {job.claim_generation})
                      {job.last_error && <div className="text-xs muted">Error: {job.last_error}</div>}
                    </div>
                    <div className="btn-row">
                      <StatusBadge status={job.status} />
                      {job.status === 'DEAD_LETTER' && (
                        <UiButton variant="primary" size="sm" disabled={busy} onClick={() => handleReplay(job.id)}>
                          Replay DLQ
                        </UiButton>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card stack-sm">
            <h2>Audit Logs</h2>
            {auditLogs.length === 0 ? (
              <EmptyState title="No audit logs yet" description="Immutable security and financial audit events appear here." />
            ) : (
              <div className="stack-xs">
                {auditLogs.map((log) => (
                  <div key={log.id} className="row-between text-sm card-subtle">
                    <div>
                      <strong>{log.action}</strong> ({log.actor_type}) — {log.resource_type}
                    </div>
                    <div className="text-xs muted">{formatUtcDateTime(log.created_at)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <Modal open={Boolean(resolveTarget)} title="Resolve Reconciliation Conflict" onClose={() => setResolveTarget(null)}>
        {resolveTarget && (
          <form onSubmit={handleResolve} className="stack-md">
            <div>
              <label htmlFor="res-type">Resolution Policy</label>
              <select
                id="res-type"
                value={resolveForm.resolution_type}
                onChange={(e) => setResolveForm({ ...resolveForm, resolution_type: e.target.value })}
              >
                <option value="RESOLVED_PLATFORM_WRITEOFF">Platform Write-Off</option>
                <option value="RESOLVED_PROVIDER_REFUND">Provider Refund</option>
                <option value="RESOLVED_USER_RECOVERY">User Recovery</option>
              </select>
            </div>
            <div>
              <label htmlFor="res-notes">Audit Notes</label>
              <textarea
                id="res-notes"
                required
                minLength={3}
                value={resolveForm.notes}
                onChange={(e) => setResolveForm({ ...resolveForm, notes: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="res-pwd">FINANCE_ADMIN Password Confirmation</label>
              <input
                id="res-pwd"
                type="password"
                required
                value={resolveForm.current_password}
                onChange={(e) => setResolveForm({ ...resolveForm, current_password: e.target.value })}
              />
            </div>
            <UiButton type="submit" variant="primary" disabled={busy}>
              Confirm Resolution
            </UiButton>
          </form>
        )}
      </Modal>
    </div>
  );
}
