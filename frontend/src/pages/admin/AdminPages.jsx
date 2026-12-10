import { useCallback, useEffect, useState } from 'react';
import { UiButton } from '../../components/DesignSystem';
import { PasswordStrengthChecklist } from '../../components/PasswordStrengthChecklist';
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
import { evaluatePasswordStrength, getPasswordPolicyError } from '../../utils/passwordPolicy';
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

export function AdminOverviewPage({ navigate }) {
  const { adminSession } = useAuth();
  const [overview, setOverview] = useState(null);
  const [recentUsers, setRecentUsers] = useState([]);
  const [recentPayments, setRecentPayments] = useState([]);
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
        adminService.listUsers({ page: 1, page_size: 8 }),
        adminService.listSalaryPayments({ page: 1, page_size: 8 }),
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

  const todayStr = new Date().toLocaleDateString('en-NG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  return (
    <div className="stack-md">
      <div className="row-between">
        <div>
          <h1>Hello, {adminSession?.firstName || 'Admin'}</h1>
          <p className="muted text-sm">{todayStr} — Confirmed-salary platform overview</p>
        </div>
        <div className="btn-row">
          <UiButton variant="outline" size="sm" onClick={() => setRunsOpen(true)}>
            Admin Test Runs
          </UiButton>
          <UiButton variant="primary" size="sm" withArrow onClick={() => navigate('/admin/users')}>
            Manage Users
          </UiButton>
        </div>
      </div>

      <ApiAlert error={error} onRetry={loadAll} />

      {overview && (
        <section className="kpi-grid" aria-label="Admin Platform KPIs">
          <div className="kpi-card-blue">
            <div className="row-between">
              <span className="kpi-label">Total Users</span>
              <UiButton variant="textlink" size="sm" onClick={() => navigate('/admin/users')}>
                Browse/view all
              </UiButton>
            </div>
            <div className="kpi-value">{overview.total_users}</div>
          </div>

          <div className="kpi-card-blue">
            <span className="kpi-label">Verified Users</span>
            <div className="kpi-value">{overview.verified_users}</div>
            <span className="text-xs muted">KYC Approved</span>
          </div>

          <div className="kpi-card-blue">
            <span className="kpi-label">Unverified Users</span>
            <div className="kpi-value">{overview.unverified_users}</div>
            <span className="text-xs muted">Pending / Incomplete KYC</span>
          </div>

          <div className="kpi-card-blue">
            <span className="kpi-label">Total Confirmed Salary Paid</span>
            <div className="kpi-value mono">{formatNairaFromKobo(overview.total_confirmed_salary_kobo)}</div>
          </div>
        </section>
      )}

      <section className="grid-2">
        {/* Recent Users */}
        <div className="card stack-sm">
          <div className="card-header">
            <h2>Recent Users</h2>
            <UiButton variant="textlink" size="sm" onClick={() => navigate('/admin/users')}>
              View all
            </UiButton>
          </div>
          {recentUsers.length === 0 ? (
            <EmptyState title="No users registered yet" description="Registered customers will appear here." />
          ) : (
            <div className="desktop-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>KYC</th>
                    <th>Joined</th>
                  </tr>
                </thead>
                <tbody>
                  {recentUsers.map((u) => (
                    <tr
                      key={u.id}
                      className="clickable-row"
                      onClick={() => navigate(`/admin/users/${u.id}`)}
                    >
                      <td>
                        <strong>{u.first_name} {u.last_name}</strong>
                        <div className="text-xs muted">{u.email}</div>
                      </td>
                      <td><StatusBadge status={u.kyc_status} /></td>
                      <td className="text-xs muted">{formatUtcDate(u.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mobile-list">
            {recentUsers.map((u) => (
              <button
                key={u.id}
                type="button"
                className="card-subtle stack-xs clickable-row"
                style={{ textAlign: 'left', width: '100%' }}
                onClick={() => navigate(`/admin/users/${u.id}`)}
              >
                <div className="row-between">
                  <strong>{u.first_name} {u.last_name}</strong>
                  <StatusBadge status={u.kyc_status} />
                </div>
                <div className="text-xs muted">{u.email}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Recent Salary Payments */}
        <div className="card stack-sm">
          <div className="card-header">
            <h2>Recent Salary Payments</h2>
          </div>
          {recentPayments.length === 0 ? (
            <EmptyState title="No salary payments yet" description="Confirmed or held salary credits appear here." />
          ) : (
            <div className="desktop-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Net Credit</th>
                    <th>Classification</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {recentPayments.map((p) => (
                    <tr
                      key={p.id}
                      className="clickable-row"
                      onClick={() => setSelectedPayment(p)}
                    >
                      <td>
                        <strong className="mono">{formatNairaFromKobo(p.net_amount_kobo)}</strong>
                        <div className="text-xs muted">{formatUtcDateTime(p.created_at)}</div>
                      </td>
                      <td><StatusBadge status={p.classification} /></td>
                      <td><StatusBadge status={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mobile-list">
            {recentPayments.map((p) => (
              <button
                key={p.id}
                type="button"
                className="card-subtle stack-xs clickable-row"
                style={{ textAlign: 'left', width: '100%' }}
                onClick={() => setSelectedPayment(p)}
              >
                <div className="row-between">
                  <strong className="mono">{formatNairaFromKobo(p.net_amount_kobo)}</strong>
                  <StatusBadge status={p.status} />
                </div>
                <div className="text-xs muted">{p.classification} • {formatUtcDateTime(p.created_at)}</div>
              </button>
            ))}
          </div>
        </div>
      </section>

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

export function AdminUsersPage({ navigate }) {
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [userDetailsMap, setUserDetailsMap] = useState({});
  const [salaryPayments, setSalaryPayments] = useState([]);
  const [searchQ, setSearchQ] = useState('');
  const [kycFilter, setKycFilter] = useState('ALL'); // ALL | VERIFIED | UNVERIFIED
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
        adminService.listUsers({ q: searchQ.trim() || undefined, page: 1, page_size: 30 }),
        adminService.listSalaryPayments({ classification: 'CONFIRMED_SALARY', page: 1, page_size: 100 }),
      ]);
      const items = us.items || [];
      setOverview(ov);
      setUsers(items);
      setSalaryPayments(sp.items || []);

      // Hydrate virtual account & eligibility state safely for listed users
      const details = await Promise.all(
        items.slice(0, 20).map((u) => adminService.getUser(u.id).catch(() => null))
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

  if (loading) return <LoadingBlock label="Loading customer directory..." />;

  return (
    <div className="stack-md">
      <div className="row-between">
        <div>
          <h1>Manage Users</h1>
          <p className="muted text-sm">
            Inspect customer accounts, virtual salary collections, and trigger Paystack sandbox test pay-ins (`FR-30`, `FR-32`).
          </p>
        </div>
        <UiButton variant="outline" size="sm" onClick={() => setRunsOpen(true)}>
          Admin Test Runs
        </UiButton>
      </div>

      <ApiAlert error={error} onRetry={loadAll} />

      {overview && (
        <section className="kpi-grid">
          <div className="kpi-card-blue">
            <span className="kpi-label">Total Users</span>
            <div className="kpi-value">{overview.total_users}</div>
          </div>
          <div className="kpi-card-blue">
            <span className="kpi-label">Verified Users</span>
            <div className="kpi-value">{overview.verified_users}</div>
          </div>
          <div className="kpi-card-blue">
            <span className="kpi-label">Unverified Users</span>
            <div className="kpi-value">{overview.unverified_users}</div>
          </div>
          <div className="kpi-card-blue">
            <span className="kpi-label">Total Confirmed Paid</span>
            <div className="kpi-value mono">{formatNairaFromKobo(overview.total_confirmed_salary_kobo)}</div>
          </div>
        </section>
      )}

      <div className="card stack-md">
        <div className="row-between">
          <div className="filter-pill-row" role="group" aria-label="Filter users by KYC status">
            {[
              ['ALL', 'All'],
              ['VERIFIED', 'Verified'],
              ['UNVERIFIED', 'Unverified'],
            ].map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={`filter-pill${kycFilter === val ? ' active' : ''}`}
                onClick={() => setKycFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadAll();
            }}
            className="row-gap"
          >
            <label htmlFor="manage-users-search" className="sr-only">Search employees</label>
            <input
              id="manage-users-search"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="Search name or email..."
              style={{ minWidth: 220 }}
            />
            <UiButton type="submit" variant="outline" size="sm">
              Search
            </UiButton>
          </form>
        </div>

        {filteredUsers.length === 0 ? (
          <EmptyState title="No users matching filters" description="Try switching status filter pills or clearing the search query." />
        ) : (
          <>
            <div className="desktop-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Country</th>
                    <th>Date Joined</th>
                    <th>KYC Verification</th>
                    <th>Salary Account</th>
                    <th>Total Confirmed Paid</th>
                    <th>Expected Pay Date</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.map((u) => {
                    const detail = userDetailsMap[u.id];
                    const va = detail?.virtual_account;
                    const payEligible = Boolean(
                      u.kyc_status === 'APPROVED' && va && va.status === 'ACTIVE'
                    );
                    const totalPaid = sumConfirmedForUser(salaryPayments, u.id);

                    return (
                      <tr key={u.id}>
                        <td>
                          <button
                            type="button"
                            className="btn-textlink"
                            style={{ padding: 0, textAlign: 'left', fontWeight: 700 }}
                            onClick={() => navigate(`/admin/users/${u.id}`)}
                          >
                            {u.first_name} {u.last_name}
                          </button>
                          <div className="text-xs muted">{u.email}</div>
                        </td>
                        <td>{u.country_code || 'NG'}</td>
                        <td className="text-xs muted">{formatUtcDate(u.created_at)}</td>
                        <td><StatusBadge status={u.kyc_status} /></td>
                        <td className="mono text-xs">{maskAccountNumber(va?.account_number)}</td>
                        <td className="mono text-sm">{formatNairaFromKobo(totalPaid)}</td>
                        <td className="text-xs muted">{u.expected_salary_day ? `Day ${u.expected_salary_day}` : 'Not set'}</td>
                        <td>
                          <div className="btn-row">
                            <UiButton
                              variant={payEligible ? 'primary' : 'inactive'}
                              size="sm"
                              disabled={!payEligible}
                              title={
                                payEligible
                                  ? 'Initiate Paystack sandbox test pay-in'
                                  : 'Requires Approved KYC & Active Virtual Account'
                              }
                              onClick={() => setPayinUser(u)}
                            >
                              Pay salary
                            </UiButton>
                            <UiButton variant="outline" size="sm" onClick={() => navigate(`/admin/users/${u.id}`)}>
                              Inspect
                            </UiButton>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mobile-list">
              {filteredUsers.map((u) => {
                const detail = userDetailsMap[u.id];
                const va = detail?.virtual_account;
                const payEligible = Boolean(u.kyc_status === 'APPROVED' && va && va.status === 'ACTIVE');
                const totalPaid = sumConfirmedForUser(salaryPayments, u.id);
                return (
                  <div key={u.id} className="card-subtle stack-xs">
                    <div className="row-between">
                      <button
                        type="button"
                        className="btn-textlink"
                        style={{ padding: 0, fontWeight: 700 }}
                        onClick={() => navigate(`/admin/users/${u.id}`)}
                      >
                        {u.first_name} {u.last_name}
                      </button>
                      <StatusBadge status={u.kyc_status} />
                    </div>
                    <div className="text-xs muted">
                      {maskAccountNumber(va?.account_number)} • Paid {formatNairaFromKobo(totalPaid)}
                    </div>
                    <div className="btn-row">
                      <UiButton
                        variant={payEligible ? 'primary' : 'inactive'}
                        size="sm"
                        disabled={!payEligible}
                        title={
                          payEligible
                            ? 'Initiate Paystack sandbox test pay-in'
                            : 'Requires Approved KYC & Active Virtual Account'
                        }
                        onClick={() => setPayinUser(u)}
                      >
                        Pay salary
                      </UiButton>
                      <UiButton variant="outline" size="sm" onClick={() => navigate(`/admin/users/${u.id}`)}>
                        Inspect
                      </UiButton>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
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

export function AdminUserDetailPage({ userId, navigate }) {
  const [userDetail, setUserDetail] = useState(null);
  const [destinations, setDestinations] = useState({ wallets: [], beneficiaries: [], rules: [] });
  const [salaryPayments, setSalaryPayments] = useState([]);
  const [executions, setExecutions] = useState([]);
  const [activeTab, setActiveTab] = useState('transactions'); // transactions | split | wallets | beneficiary | profile
  const [txFilter, setTxFilter] = useState('ALL'); // ALL | WALLET | BENEFICIARY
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
      <div className="stack-md">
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
  const payEligible = Boolean(
    userDetail.kyc_status === 'APPROVED' &&
      userDetail.virtual_account &&
      userDetail.virtual_account.status === 'ACTIVE'
  );
  const totalConfirmedPaidKobo = sumConfirmedForUser(salaryPayments, userDetail.id);

  // Flatten execution items for Transactions / Wallet Activity
  const executionItems = executions.flatMap((ex) =>
    (ex.items || []).map((it) => ({ ...it, executed_at: ex.executed_at, trigger_type: ex.trigger_type }))
  );

  const filteredExecutionItems = executionItems.filter((it) => {
    if (txFilter === 'WALLET') return it.target_type === 'WALLET';
    if (txFilter === 'BENEFICIARY') return it.target_type === 'BENEFICIARY';
    return true;
  });

  return (
    <div className="stack-md">
      <div>
        <UiButton variant="textlink" size="sm" onClick={() => navigate('/admin/users')}>
          &larr; Back to Manage Users
        </UiButton>
      </div>

      {/* Profile Header */}
      <div className="card row-between">
        <div className="row-gap">
          <div
            className="profile-avatar"
            style={{ width: 48, height: 48, fontSize: '1.1rem' }}
            aria-hidden="true"
          >
            {(userDetail.first_name || 'U').charAt(0).toUpperCase()}
          </div>
          <div>
            <div className="row-gap">
              <h1 style={{ margin: 0 }}>{userDetail.first_name} {userDetail.last_name}</h1>
              <StatusBadge status={userDetail.kyc_status === 'APPROVED' ? 'APPROVED' : userDetail.kyc_status} />
            </div>
            <div className="text-sm muted">{userDetail.email} • Country: {userDetail.country_code || 'NG'}</div>
          </div>
        </div>

        <UiButton
          variant={payEligible ? 'primary' : 'inactive'}
          size="lg"
          withArrow
          disabled={!payEligible}
          title={
            payEligible
              ? 'Initiate Paystack sandbox test pay-in'
              : 'Requires Approved KYC & Active Virtual Account'
          }
          onClick={() => setPayinOpen(true)}
        >
          Pay salary
        </UiButton>
      </div>

      <ApiAlert error={error} onRetry={loadAll} />

      {/* 4 KPI Cards */}
      <section className="kpi-grid">
        <div className="kpi-card-blue">
          <span className="kpi-label">Active Wallets</span>
          <div className="kpi-value">{wallets.length}</div>
        </div>
        <div className="kpi-card-blue">
          <span className="kpi-label">Saved Beneficiaries</span>
          <div className="kpi-value">{beneficiaries.length}</div>
        </div>
        <div className="kpi-card-blue">
          <span className="kpi-label">Active Split Rules</span>
          <div className="kpi-value">{activeRules.length}</div>
        </div>
        <div className="kpi-card-blue">
          <span className="kpi-label">Expected Salary Date</span>
          <div className="kpi-value" style={{ fontSize: '1.2rem' }}>
            {userDetail.expected_salary_day ? `Day ${userDetail.expected_salary_day}` : 'Not set'}
          </div>
        </div>
      </section>

      {/* 5 Sub-Tabs */}
      <div className="card stack-md">
        <nav className="subtab-bar" role="tablist" aria-label="User inspection tabs">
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
              className={`subtab-btn${activeTab === key ? ' active' : ''}`}
              onClick={() => setActiveTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>

        {activeTab === 'transactions' && (
          <div className="stack-md">
            <div className="filter-pill-row">
              {[
                ['ALL', 'All'],
                ['WALLET', 'Wallet'],
                ['BENEFICIARY', 'Beneficiary'],
              ].map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`filter-pill${txFilter === val ? ' active' : ''}`}
                  onClick={() => setTxFilter(val)}
                >
                  {label}
                </button>
              ))}
            </div>

            {txFilter === 'ALL' && salaryPayments.length > 0 && (
              <div className="stack-xs">
                <h3>Salary Collection Credits</h3>
                {salaryPayments.map((p) => (
                  <div key={p.id} className="row-between card-subtle text-sm">
                    <div>
                      <strong className="mono">+{formatNairaFromKobo(p.net_amount_kobo)}</strong>
                      <div className="text-xs muted">{p.provider_reference} • {formatUtcDateTime(p.created_at)}</div>
                    </div>
                    <div className="row-gap">
                      <StatusBadge status={p.classification} />
                      <StatusBadge status={p.status} />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="stack-xs">
              <h3>Split Execution Allocations</h3>
              {filteredExecutionItems.length === 0 ? (
                <EmptyState title="No split allocations yet" description="Allocated wallet and beneficiary items for this user appear here." />
              ) : (
                filteredExecutionItems.map((it) => (
                  <div key={it.id} className="row-between card-subtle text-sm">
                    <div>
                      <strong>{it.target_type}</strong> ({it.trigger_type})
                      <div className="text-xs muted">{formatUtcDateTime(it.executed_at)}</div>
                    </div>
                    <div className="row-gap">
                      <span className="mono">{formatNairaFromKobo(it.allocated_amount_kobo)}</span>
                      <StatusBadge status={it.status} />
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === 'split' && (
          <div className="stack-md">
            <h3>Configured Split Rules ({rules.length})</h3>
            {rules.length === 0 ? (
              <EmptyState title="No split rules configured" description="This user has not created any salary partition rules yet." />
            ) : (
              <div className="desktop-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Priority</th>
                      <th>Rule Name</th>
                      <th>Target</th>
                      <th>Method / Value</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rules.map((r) => (
                      <tr key={r.id}>
                        <td>#{r.priority}</td>
                        <td>{r.name}</td>
                        <td>{r.target_type}</td>
                        <td className="mono">
                          {r.allocation_type === 'FIXED'
                            ? formatNairaFromKobo(r.fixed_amount_kobo)
                            : formatPercentFromBps(r.percentage_bps)}
                        </td>
                        <td><StatusBadge status={r.effective_operational_status || r.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="mobile-list">
              {rules.map((r) => (
                <div key={r.id} className="card-subtle stack-xs">
                  <div className="row-between">
                    <strong>#{r.priority} {r.name}</strong>
                    <StatusBadge status={r.effective_operational_status || r.status} />
                  </div>
                  <div className="text-xs mono">
                    {r.target_type} •{' '}
                    {r.allocation_type === 'FIXED'
                      ? formatNairaFromKobo(r.fixed_amount_kobo)
                      : formatPercentFromBps(r.percentage_bps)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'wallets' && (
          <div className="stack-md">
            {wallets.length === 0 ? (
              <EmptyState title="No wallets created yet" description="User savings goal wallets appear here." />
            ) : (
              <div className="grid-2">
                {wallets.map((w, idx) => (
                  <div
                    key={w.id}
                    className="wallet-color-card"
                    style={{ background: WALLET_PALETTES[idx % WALLET_PALETTES.length] }}
                  >
                    <div className="row-between">
                      <strong>{w.name}</strong>
                      <StatusBadge status="ACTIVE" />
                    </div>
                    <div className="kpi-value mono">{formatNairaFromKobo(w.balance_kobo)}</div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: w.balance_kobo !== '0' ? '100%' : '10%' }} />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="stack-xs">
              <h3>All Wallet Activity</h3>
              {executionItems.filter((it) => it.target_type === 'WALLET').length === 0 ? (
                <p className="text-sm muted">No wallet allocation movements yet.</p>
              ) : (
                executionItems
                  .filter((it) => it.target_type === 'WALLET')
                  .map((it) => (
                    <div key={it.id} className="row-between card-subtle text-sm">
                      <span>{formatUtcDateTime(it.executed_at)}</span>
                      <div className="row-gap">
                        <span className="mono">{formatNairaFromKobo(it.allocated_amount_kobo)}</span>
                        <StatusBadge status={it.status} />
                      </div>
                    </div>
                  ))
              )}
            </div>
          </div>
        )}

        {activeTab === 'beneficiary' && (
          <div className="stack-sm">
            <p className="text-xs muted">Read-only beneficiary inspection (masked NUBANs — deletion disabled in Admin Console).</p>
            {beneficiaries.length === 0 ? (
              <EmptyState title="No beneficiaries saved" description="User-configured external bank recipients appear here." />
            ) : (
              <div className="grid-2">
                {beneficiaries.map((b) => (
                  <div key={b.id} className="card-subtle stack-xs">
                    <div className="row-between">
                      <strong>{b.name}</strong>
                      <span className="mono text-sm">{b.account_number_masked}</span>
                    </div>
                    <div className="text-xs muted">{b.bank_name} • {b.account_name}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'profile' && (
          <div className="grid-2">
            <div className="card-subtle stack-md">
              <h3>Dedicated Virtual Account</h3>
              {userDetail.virtual_account ? (
                <div className="stack-xs">
                  <div className="row-between">
                    <span className="mono" style={{ fontSize: '1.25rem', fontWeight: 700 }}>
                      {userDetail.virtual_account.account_number}
                    </span>
                    <StatusBadge status={userDetail.virtual_account.status} />
                  </div>
                  <div className="text-sm muted">{userDetail.virtual_account.bank_name}</div>
                  <UiButton
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      navigator.clipboard?.writeText(userDetail.virtual_account.account_number);
                      setCopiedVa(true);
                      setTimeout(() => setCopiedVa(false), 1800);
                    }}
                  >
                    {copiedVa ? 'Copied' : 'Copy Account Number'}
                  </UiButton>
                </div>
              ) : (
                <p className="text-sm muted">Virtual collection account has not been provisioned yet.</p>
              )}

              <div style={{ borderTop: '1px solid var(--gray-150)', paddingTop: '0.75rem' }} className="stack-xs text-sm">
                <strong>KYC Checklist</strong>
                <div className="row-between">
                  <span className="muted">Email Verified</span>
                  <StatusBadge status={userDetail.email_verified ? 'APPROVED' : 'PENDING'} />
                </div>
                <div className="row-between">
                  <span className="muted">KYC Status</span>
                  <StatusBadge status={userDetail.kyc_status} />
                </div>
                <div className="row-between">
                  <span className="muted">Identity Document</span>
                  <span className="mono">
                    {userDetail.latest_kyc
                      ? `${userDetail.latest_kyc.id_type}: ${userDetail.latest_kyc.id_number_masked}`
                      : 'Not submitted'}
                  </span>
                </div>
              </div>
            </div>

            <div className="card-subtle stack-sm">
              <h3>Other Details</h3>
              {/* Explicit PRD data-label fix: Expected Salary Day + Total Confirmed Salary (never phone under Salary Amount) */}
              <div className="stack-xs text-sm">
                <div className="row-between">
                  <span className="muted">Expected Salary Day</span>
                  <strong>{userDetail.expected_salary_day ? `Day ${userDetail.expected_salary_day}` : 'Not set'}</strong>
                </div>
                <div className="row-between">
                  <span className="muted">Total Confirmed Salary</span>
                  <strong className="mono">{formatNairaFromKobo(totalConfirmedPaidKobo)}</strong>
                </div>
                <div className="row-between">
                  <span className="muted">Phone Number (Masked)</span>
                  <span className="mono">{userDetail.phone || 'Not provided'}</span>
                </div>
                <div className="row-between">
                  <span className="muted">Member Since</span>
                  <span>{formatUtcDate(userDetail.created_at)}</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      <AdminPayInModal
        targetUser={userDetail}
        open={payinOpen}
        onClose={() => setPayinOpen(false)}
        onCompleted={loadAll}
      />
    </div>
  );
}

export function AdminSettingsPage({ navigate }) {
  const { adminSession, setAdminSession, logoutAdmin } = useAuth();
  const [profile, setProfile] = useState({
    first_name: adminSession?.firstName || 'Admin',
    last_name: adminSession?.lastName || '',
    phone: adminSession?.phone || '',
  });
  const [pwdForm, setPwdForm] = useState({ current_password: '', new_password: '', confirm_password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      const updated = await adminService.updateProfile({
        first_name: profile.first_name.trim(),
        last_name: profile.last_name.trim(),
        phone: profile.phone.trim() || undefined,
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

  const { allPassed: isAdminNewPasswordStrong } = evaluatePasswordStrength(pwdForm.new_password);

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (!isAdminNewPasswordStrong) {
      setError({ message: getPasswordPolicyError(pwdForm.new_password) });
      return;
    }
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

  return (
    <div className="stack-md">
      <div>
        <h1>Admin Settings</h1>
        <p className="muted text-sm">Manage administrator personal details and portal password security.</p>
      </div>

      <ApiAlert error={error} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      <div className="admin-settings-grid">
        {/* Left #EBF6FE Admin Profile Card */}
        <aside className="admin-profile-blue-card">
          <div className="row-gap">
            <span className="profile-avatar" style={{ width: 46, height: 46, fontSize: '1.1rem' }}>
              {(profile.first_name || 'A').charAt(0).toUpperCase()}
            </span>
            <div>
              <strong>{profile.first_name} {profile.last_name}</strong>
              <div className="text-xs muted">{adminSession?.email || 'Operations Administrator'}</div>
            </div>
          </div>

          <div className="row-between text-xs">
            <span className="muted">Portal Tier</span>
            <StatusBadge status={adminSession?.adminTier || 'STANDARD_ADMIN'} />
          </div>

          <UiButton variant="outline" size="sm" onClick={handleSignOut}>
            Sign Out
          </UiButton>
        </aside>

        {/* Right Personal Details + Security */}
        <div className="stack-md">
          <div className="card stack-md">
            <h2>Personal details</h2>
            <form onSubmit={handleSaveProfile} className="stack-sm">
              <div className="form-grid">
                <div>
                  <label htmlFor="adm-first">First name</label>
                  <input
                    id="adm-first"
                    required
                    value={profile.first_name}
                    onChange={(e) => setProfile({ ...profile, first_name: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor="adm-last">Last name</label>
                  <input
                    id="adm-last"
                    required
                    value={profile.last_name}
                    onChange={(e) => setProfile({ ...profile, last_name: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <label htmlFor="adm-email-ro">Email address</label>
                <input id="adm-email-ro" disabled value={adminSession?.email || ''} />
              </div>
              <div>
                <label htmlFor="adm-phone">Phone Number</label>
                <input
                  id="adm-phone"
                  value={profile.phone}
                  onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                  placeholder="+234..."
                />
              </div>
              <div>
                <UiButton type="submit" variant="primary" disabled={busy}>
                  Save Personal Details
                </UiButton>
              </div>
            </form>
          </div>

          <div className="card stack-md">
            <h2>Security</h2>
            <form onSubmit={handleChangePassword} className="stack-sm">
              <div>
                <label htmlFor="adm-cur-pwd">Current Password</label>
                <input
                  id="adm-cur-pwd"
                  type="password"
                  required
                  value={pwdForm.current_password}
                  onChange={(e) => setPwdForm({ ...pwdForm, current_password: e.target.value })}
                />
              </div>
              <div className="form-grid">
                <div>
                  <label htmlFor="adm-new-pwd">New Password</label>
                  <input
                    id="adm-new-pwd"
                    type="password"
                    minLength={8}
                    required
                    aria-describedby="admin-settings-password-checklist"
                    value={pwdForm.new_password}
                    onChange={(e) => setPwdForm({ ...pwdForm, new_password: e.target.value })}
                  />
                  <PasswordStrengthChecklist id="admin-settings-password-checklist" password={pwdForm.new_password} />
                </div>
                <div>
                  <label htmlFor="adm-conf-pwd">Confirm New Password</label>
                  <input
                    id="adm-conf-pwd"
                    type="password"
                    minLength={8}
                    required
                    value={pwdForm.confirm_password}
                    onChange={(e) => setPwdForm({ ...pwdForm, confirm_password: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <UiButton type="submit" variant="primary" disabled={busy || !isAdminNewPasswordStrong}>
                  Change password
                </UiButton>
              </div>
            </form>
          </div>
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
