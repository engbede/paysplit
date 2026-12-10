import { useCallback, useEffect, useState } from 'react';
import {
  NotificationDeck,
  SalaryProgressRing,
  SetupChecklistWizard,
  UiButton,
} from '../../components/DesignSystem';
import {
  ApiAlert,
  EmptyState,
  KycGateBanner,
  LoadingBlock,
  Modal,
  StatusBadge,
  UnclassifiedHoldBanner,
} from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { allocationsService } from '../../services/allocationsService';
import { newIdempotencyKey } from '../../services/apiClient';
import { beneficiariesService } from '../../services/beneficiariesService';
import { dashboardService } from '../../services/dashboardService';
import { notificationsService } from '../../services/notificationsService';
import { rulesService } from '../../services/rulesService';
import { formatNairaFromKobo, formatUtcDate, formatUtcDateTime } from '../../utils/kobo';

export function DashboardPage({ navigate }) {
  const { user, loadUser } = useAuth();
  const [summary, setSummary] = useState(null);
  const [salaryPayments, setSalaryPayments] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [counts, setCounts] = useState({ wallets: 0, beneficiaries: 0, rules: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionNotice, setActionNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Manual Run Now modal & Setup Checklist modal
  const [runNowModalOpen, setRunNowModalOpen] = useState(false);
  const [setupModalOpen, setSetupModalOpen] = useState(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('setup') === '1'
  );
  const [previewData, setPreviewData] = useState(null);
  const [runIdempotencyKey, setRunIdempotencyKey] = useState('');
  const [lastExecution, setLastExecution] = useState(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, payRes, notifRes, benRes, ruleRes] = await Promise.all([
        dashboardService.getSummary(),
        dashboardService.listSalaryPayments({ page: 1, page_size: 10 }),
        notificationsService.list(1, 3).catch(() => ({ items: [] })),
        beneficiariesService.list().catch(() => ({ total_items: 0, items: [] })),
        rulesService.list('ALL').catch(() => ({ items: [] })),
      ]);
      setSummary(sumRes);
      setSalaryPayments(payRes.items || []);
      setNotifications(notifRes.items || []);
      setCounts({
        wallets: (sumRes.wallets || []).length,
        beneficiaries: benRes.total_items ?? (benRes.items || []).length,
        rules: (ruleRes.items || []).length,
      });
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleProvisionVA = async () => {
    setBusy(true);
    setError(null);
    try {
      await dashboardService.provisionVirtualAccount();
      setActionNotice('Salary collection virtual account provisioned.');
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSalaryDay = async (day) => {
    setBusy(true);
    setError(null);
    try {
      await dashboardService.updateSalarySettings(Number(day));
      setActionNotice('Expected salary day updated (short-month clamping applies automatically).');
      await Promise.all([loadAll(), loadUser()]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleOpenRunNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const preview = await allocationsService.previewRunNow({});
      setPreviewData(preview);
      setRunIdempotencyKey(newIdempotencyKey());
      setRunNowModalOpen(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRunNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await allocationsService.confirmRunNow(
        previewData?.source_type === 'WALLET_SALARY_RETURN'
          ? { wallet_salary_return_id: previewData.source_id }
          : { salary_payment_id: previewData?.source_id },
        runIdempotencyKey
      );
      setLastExecution(result);
      setRunNowModalOpen(false);
      setActionNotice(`Manual Run Now completed with status ${result.status}.`);
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleClassify = async (paymentId, classification) => {
    setBusy(true);
    setError(null);
    try {
      await dashboardService.classifySalaryPayment(paymentId, {
        classification,
        reason: `Customer classified credit as ${classification}`,
      });
      setActionNotice(`Credit updated to ${classification}.`);
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingBlock label="Loading salary overview..." />;

  const heldCredits = salaryPayments.filter(
    (p) => p.classification === 'UNCLASSIFIED' || p.classification === 'NON_SALARY_HOLD'
  );

  return (
    <div className="stack-md">
      {/* Dark-Navy Top Banner with Primary CTA */}
      <section className="navy-banner" aria-label="Payday Summary Banner">
        <div className="stack-xs">
          <span style={{ fontSize: '0.8125rem', color: '#85CAF9', fontWeight: 600 }}>
            Welcome back, {user?.first_name || 'Member'}
          </span>
          <h1 style={{ margin: 0 }}>Your Salary Clearing & Automation Hub</h1>
          <p style={{ margin: 0, color: '#ADDCFB', fontSize: '0.92rem' }}>
            Next expected payday: <strong>{formatUtcDate(summary?.next_expected_salary_date)}</strong> • Next split:{' '}
            <strong>{formatUtcDate(summary?.next_expected_split_date)}</strong>
          </p>
        </div>

        <div className="btn-row">
          {summary?.has_eligible_unallocated_funds ? (
            <UiButton variant="primary" size="lg" withArrow disabled={busy} onClick={handleOpenRunNow}>
              Run Split Now
            </UiButton>
          ) : user?.kyc_status !== 'APPROVED' ? (
            <UiButton variant="primary" size="lg" withArrow onClick={() => navigate('/onboarding/kyc')}>
              Complete KYC
            </UiButton>
          ) : !summary?.virtual_account ? (
            <UiButton variant="primary" size="lg" withArrow disabled={busy} onClick={handleProvisionVA}>
              Provision Account
            </UiButton>
          ) : (
            <UiButton variant="primary" size="lg" withArrow onClick={() => navigate('/split-rules')}>
              Manage Split Rules
            </UiButton>
          )}
          <UiButton variant="outline" size="lg" onClick={() => setSetupModalOpen(true)}>
            Setup Checklist
          </UiButton>
        </div>
      </section>

      <KycGateBanner
        kycStatus={user?.kyc_status}
        emailVerified={user?.email_verified}
        onStartKyc={() => navigate('/onboarding/kyc')}
        onResendEmail={() => navigate('/verify-email')}
      />

      <UnclassifiedHoldBanner count={heldCredits.length} onReview={() => navigate('/transactions')} />
      <ApiAlert error={error} onRetry={loadAll} onNavigate={navigate} />

      {actionNotice && (
        <div className="alert alert-success" role="status">
          <span>{actionNotice}</span>
        </div>
      )}

      {lastExecution && lastExecution.items?.some((i) => i.status === 'SKIPPED_INSUFFICIENT_FUNDS') && (
        <div className="alert alert-warning" role="status">
          <div>
            <strong>Partial split completed</strong>
            <p className="text-sm">
              One or more rules were marked <code>SKIPPED_INSUFFICIENT_FUNDS</code> because the available unallocated balance was lower than the rule amount.
            </p>
          </div>
        </div>
      )}

      {/* 4-Column KPI Summary Row */}
      <section className="kpi-grid" aria-label="Salary balance summary">
        <div className="card">
          <div className="kpi-label">Unallocated Clearing Balance</div>
          <div className="kpi-value">{formatNairaFromKobo(summary?.remaining_salary_kobo || '0')}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Total Salary Received</div>
          <div className="kpi-value">{formatNairaFromKobo(summary?.salary_received_kobo || '0')}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Total Allocated</div>
          <div className="kpi-value">{formatNairaFromKobo(summary?.total_allocated_kobo || '0')}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Total Goal Wallets</div>
          <div className="kpi-value">{formatNairaFromKobo(summary?.total_goal_wallets_balance_kobo || '0')}</div>
        </div>
      </section>

      {/* Partition Progress Ring + Stacked Dark-Navy Notification Deck */}
      <section className="grid-dashboard-main">
        <SalaryProgressRing
          salaryReceivedKobo={summary?.salary_received_kobo || '0'}
          totalAllocatedKobo={summary?.total_allocated_kobo || '0'}
          remainingKobo={summary?.remaining_salary_kobo || '0'}
        />

        <div className="stack-xs">
          <div className="row-between">
            <h2 style={{ margin: 0 }}>Alerts & Notifications</h2>
            <UiButton variant="textlink" size="sm" onClick={() => navigate('/settings')}>
              All alerts
            </UiButton>
          </div>
          <NotificationDeck items={notifications} onView={() => navigate('/settings')} />
        </div>
      </section>

      {/* 4-Step Setup Checklist Wizard */}
      <SetupChecklistWizard
        user={user}
        summary={summary}
        walletsCount={counts.wallets}
        beneficiariesCount={counts.beneficiaries}
        rulesCount={counts.rules}
        busy={busy}
        onProvisionVA={handleProvisionVA}
        onSaveSalaryDay={handleSaveSalaryDay}
        onRefreshDashboard={loadAll}
        navigate={navigate}
        isModal={setupModalOpen}
        onClose={() => {
          setSetupModalOpen(false);
          navigate('/dashboard');
        }}
      />

      {/* Incoming Credits & Classification Review */}
      <section className="card stack-sm">
        <div className="card-header">
          <h2>Recent Incoming Credits</h2>
          <UiButton variant="outline" size="sm" onClick={() => navigate('/transactions')}>
            Full History
          </UiButton>
        </div>
        {salaryPayments.length === 0 ? (
          <EmptyState
            title="No salary received yet"
            description="Transfers received into your dedicated salary collection account appear here and trigger active split rules automatically."
          />
        ) : (
          <>
            <div className="desktop-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Received</th>
                    <th>Net Credit</th>
                    <th>Unallocated</th>
                    <th>Classification</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {salaryPayments.map((p) => (
                    <tr key={p.id}>
                      <td>{formatUtcDateTime(p.created_at)}</td>
                      <td className="mono">{formatNairaFromKobo(p.net_amount_kobo)}</td>
                      <td className="mono">{formatNairaFromKobo(p.unallocated_available_kobo)}</td>
                      <td><StatusBadge status={p.classification} /></td>
                      <td><StatusBadge status={p.status} /></td>
                      <td>
                        {p.classification !== 'CONFIRMED_SALARY' ? (
                          <UiButton
                            variant="primary"
                            size="sm"
                            disabled={busy}
                            onClick={() => handleClassify(p.id, 'CONFIRMED_SALARY')}
                          >
                            Confirm as Salary
                          </UiButton>
                        ) : (
                          <span className="muted text-xs">Eligible</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mobile-list">
              {salaryPayments.map((p) => (
                <div key={p.id} className="card stack-xs">
                  <div className="row-between">
                    <strong className="mono">{formatNairaFromKobo(p.net_amount_kobo)}</strong>
                    <StatusBadge status={p.classification} />
                  </div>
                  <div className="text-xs muted">Unallocated: {formatNairaFromKobo(p.unallocated_available_kobo)}</div>
                  {p.classification !== 'CONFIRMED_SALARY' && (
                    <UiButton
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => handleClassify(p.id, 'CONFIRMED_SALARY')}
                    >
                      Confirm as Salary
                    </UiButton>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      {/* Recent Splits */}
      <section className="card stack-sm">
        <h2>Recent Split Executions</h2>
        {(summary?.recent_splits || []).length === 0 ? (
          <EmptyState
            title="No split executions yet"
            description="When a confirmed salary arrives or you trigger Manual Run Now, execution results appear here."
          />
        ) : (
          <div className="stack-xs">
            {summary.recent_splits.map((s) => (
              <div key={s.id} className="row-between" style={{ padding: '0.5rem 0', borderBottom: '1px solid var(--gray-100)' }}>
                <div>
                  <strong>{s.trigger_type}</strong> — {formatUtcDateTime(s.executed_at)}
                </div>
                <div className="row-gap">
                  <span className="mono">{formatNairaFromKobo(s.total_allocated_kobo)}</span>
                  <StatusBadge status={s.status} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <Modal open={runNowModalOpen} title="Confirm Manual Run Now" onClose={() => setRunNowModalOpen(false)}>
        {previewData && (
          <div className="stack-md">
            <div className="alert alert-warning">
              <span className="text-sm">{previewData.disclaimer}</span>
            </div>
            <div className="stack-xs text-sm">
              <div className="row-between">
                <span className="muted">Source</span>
                <strong>{previewData.source_type}</strong>
              </div>
              <div className="row-between">
                <span className="muted">Available to split</span>
                <strong className="mono">{formatNairaFromKobo(previewData.available_kobo)}</strong>
              </div>
              <div className="row-between">
                <span className="muted">Total planned allocation</span>
                <strong className="mono">{formatNairaFromKobo(previewData.total_allocated_kobo)}</strong>
              </div>
              <div className="row-between">
                <span className="muted">Remaining after split</span>
                <strong className="mono">{formatNairaFromKobo(previewData.remaining_kobo)}</strong>
              </div>
            </div>

            {previewData.items?.length > 0 ? (
              <div className="stack-xs">
                {previewData.items.map((item) => (
                  <div key={item.rule_id} className="row-between text-sm">
                    <span>
                      #{item.priority} {item.rule_name} → {item.destination_name}
                    </span>
                    <div className="row-gap">
                      <span className="mono">{formatNairaFromKobo(item.computed_amount_kobo)}</span>
                      <StatusBadge status={item.would_status} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="No active rules" description="Activate at least one split rule first." />
            )}

            <div className="btn-row">
              <UiButton
                variant="primary"
                withArrow
                disabled={busy || !(previewData.items?.length > 0)}
                onClick={handleConfirmRunNow}
              >
                {busy ? 'Executing Split...' : 'Confirm & Execute Split'}
              </UiButton>
              <UiButton variant="outline" onClick={() => setRunNowModalOpen(false)}>
                Cancel
              </UiButton>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
