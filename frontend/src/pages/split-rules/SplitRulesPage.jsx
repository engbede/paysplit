import { useCallback, useEffect, useState } from 'react';
import { PrioritySlider, UiButton } from '../../components/DesignSystem';
import { ApiAlert, EmptyState, KycGateBanner, LoadingBlock, Modal, StatusBadge } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { beneficiariesService } from '../../services/beneficiariesService';
import { rulesService } from '../../services/rulesService';
import { walletsService } from '../../services/walletsService';
import {
  formatNairaFromKobo,
  formatPercentFromBps,
  nairaInputToKoboString,
  percentInputToBps,
} from '../../utils/kobo';

export function SplitRulesPage({ navigate }) {
  const { user } = useAuth();
  const [rules, setRules] = useState([]);
  const [wallets, setWallets] = useState([]);
  const [beneficiaries, setBeneficiaries] = useState([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    name: '',
    target_type: 'WALLET',
    destination_id: '',
    allocation_type: 'PERCENTAGE',
    fixed_naira: '',
    percent: '20',
    priority: 1,
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rRes, wRes, bRes] = await Promise.all([
        rulesService.list(statusFilter),
        walletsService.list(),
        beneficiariesService.list(),
      ]);
      setRules(rRes.items || []);
      setWallets(wRes.items || []);
      setBeneficiaries(bRes.items || []);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openCreate = () => {
    const firstWallet = wallets[0]?.id || '';
    const firstBen = beneficiaries[0]?.id || '';
    const targetType = firstWallet ? 'WALLET' : 'BENEFICIARY';
    setForm({
      name: '',
      target_type: targetType,
      destination_id: targetType === 'WALLET' ? firstWallet : firstBen,
      allocation_type: 'PERCENTAGE',
      fixed_naira: '',
      percent: '20',
      priority: Math.min(10, rules.length + 1),
    });
    setCreateOpen(true);
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const payload = {
        name: form.name.trim(),
        target_type: form.target_type,
        destination_id: form.destination_id,
        allocation_type: form.allocation_type,
        priority: Number(form.priority),
      };
      if (form.allocation_type === 'FIXED') {
        payload.fixed_amount_kobo = nairaInputToKoboString(form.fixed_naira);
      } else {
        payload.percentage_bps = percentInputToBps(form.percent);
      }
      await rulesService.create(payload);
      setCreateOpen(false);
      setNotice('Split rule created in DRAFT status. Confirm/activate once KYC is approved.');
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const runRuleAction = async (fn, msg) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setNotice(msg);
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingBlock label="Loading split rules..." />;

  const destOptions = form.target_type === 'WALLET' ? wallets : beneficiaries;

  return (
    <div className="stack-md">
      <div className="row-between">
        <div>
          <h1>Salary Split Rules</h1>
          <p className="muted text-sm">
            Ordered strictly by priority (`priority ASC, created_at ASC, id ASC`). Pre-KYC users save rules as Draft.
          </p>
        </div>
        <div className="btn-row">
          <label htmlFor="rules-status-filter" className="sr-only">Filter rules by status</label>
          <select
            id="rules-status-filter"
            style={{ width: 'auto' }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="ALL">All Rules</option>
            <option value="ACTIVE">Active</option>
            <option value="PAUSED">Paused</option>
            <option value="DRAFT">Draft</option>
          </select>
          <UiButton
            variant={wallets.length === 0 && beneficiaries.length === 0 ? 'inactive' : 'primary'}
            withArrow
            disabled={wallets.length === 0 && beneficiaries.length === 0}
            onClick={openCreate}
          >
            New Split Rule
          </UiButton>
        </div>
      </div>

      <KycGateBanner
        kycStatus={user?.kyc_status}
        emailVerified={user?.email_verified}
        onStartKyc={() => navigate('/onboarding/kyc')}
        onResendEmail={() => navigate('/verify-email')}
      />
      <ApiAlert error={error} onRetry={loadAll} onNavigate={navigate} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      {rules.length === 0 ? (
        <EmptyState
          title="No split rules created yet"
          description="Create priority-ordered percentage or fixed Naira rules to automate every payday."
          actionLabel={wallets.length > 0 || beneficiaries.length > 0 ? 'Create First Rule' : 'Create Wallet First'}
          onAction={() => (wallets.length > 0 || beneficiaries.length > 0 ? openCreate() : navigate('/wallets'))}
        />
      ) : (
        <>
          <div className="card desktop-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Priority</th>
                  <th>Rule Name</th>
                  <th>Target</th>
                  <th>Amount / %</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td><span className="priority-thumb-badge">#{r.priority}</span></td>
                    <td>
                      <strong>{r.name}</strong>
                      {r.blocked_reason && (
                        <div className="text-xs muted">Blocked: {r.blocked_reason}</div>
                      )}
                    </td>
                    <td>{r.target_type}</td>
                    <td className="mono">
                      {r.allocation_type === 'FIXED'
                        ? formatNairaFromKobo(r.fixed_amount_kobo)
                        : formatPercentFromBps(r.percentage_bps)}
                    </td>
                    <td><StatusBadge status={r.effective_operational_status || r.status} /></td>
                    <td>
                      <div className="btn-row">
                        {r.status === 'DRAFT' && (
                          <UiButton
                            variant="primary"
                            size="sm"
                            disabled={busy}
                            onClick={() => runRuleAction(() => rulesService.confirm(r.id), 'Rule activated.')}
                          >
                            Confirm & Activate
                          </UiButton>
                        )}
                        {r.status === 'ACTIVE' && (
                          <UiButton
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() => runRuleAction(() => rulesService.pause(r.id), 'Rule paused.')}
                          >
                            Pause
                          </UiButton>
                        )}
                        {r.status === 'PAUSED' && (
                          <UiButton
                            variant="primary"
                            size="sm"
                            disabled={busy}
                            onClick={() => runRuleAction(() => rulesService.resume(r.id), 'Rule resumed.')}
                          >
                            Resume
                          </UiButton>
                        )}
                        <UiButton
                          variant="danger"
                          size="sm"
                          disabled={busy}
                          onClick={() => runRuleAction(() => rulesService.archive(r.id), 'Rule archived.')}
                        >
                          Archive
                        </UiButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mobile-list">
            {rules.map((r) => (
              <div key={r.id} className="card stack-sm">
                <div className="row-between">
                  <strong>#{r.priority} {r.name}</strong>
                  <StatusBadge status={r.effective_operational_status || r.status} />
                </div>
                <div className="text-sm mono">
                  {r.target_type} •{' '}
                  {r.allocation_type === 'FIXED'
                    ? formatNairaFromKobo(r.fixed_amount_kobo)
                    : formatPercentFromBps(r.percentage_bps)}
                </div>
                {r.blocked_reason && <div className="text-xs muted">Blocked: {r.blocked_reason}</div>}
                <div className="btn-row">
                  {r.status === 'DRAFT' && (
                    <UiButton
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => runRuleAction(() => rulesService.confirm(r.id), 'Rule activated.')}
                    >
                      Activate
                    </UiButton>
                  )}
                  {r.status === 'ACTIVE' && (
                    <UiButton
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => runRuleAction(() => rulesService.pause(r.id), 'Rule paused.')}
                    >
                      Pause
                    </UiButton>
                  )}
                  {r.status === 'PAUSED' && (
                    <UiButton
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => runRuleAction(() => rulesService.resume(r.id), 'Rule resumed.')}
                    >
                      Resume
                    </UiButton>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      <Modal open={createOpen} title="Create Salary Split Rule" onClose={() => setCreateOpen(false)}>
        <form onSubmit={handleCreate} className="stack-md">
          <div>
            <label htmlFor="rule-name">Rule Name</label>
            <input
              id="rule-name"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Monthly Rent Reserve"
            />
          </div>

          <div className="form-grid">
            <div>
              <label htmlFor="rule-target-type">Destination Type</label>
              <select
                id="rule-target-type"
                value={form.target_type}
                onChange={(e) => {
                  const t = e.target.value;
                  const first = t === 'WALLET' ? wallets[0]?.id || '' : beneficiaries[0]?.id || '';
                  setForm({ ...form, target_type: t, destination_id: first });
                }}
              >
                <option value="WALLET">Savings Wallet</option>
                <option value="BENEFICIARY">External Beneficiary</option>
              </select>
            </div>
            <div>
              <label htmlFor="rule-dest">Destination</label>
              <select
                id="rule-dest"
                required
                value={form.destination_id}
                onChange={(e) => setForm({ ...form, destination_id: e.target.value })}
              >
                {destOptions.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="rule-alloc-type">Rule Type</label>
            <select
              id="rule-alloc-type"
              value={form.allocation_type}
              onChange={(e) => setForm({ ...form, allocation_type: e.target.value })}
            >
              <option value="PERCENTAGE">Percentage (%)</option>
              <option value="FIXED">Fixed Amount (NGN)</option>
            </select>
          </div>

          {form.allocation_type === 'FIXED' ? (
            <div>
              <label htmlFor="rule-fixed">Fixed Amount (NGN)</label>
              <input
                id="rule-fixed"
                required
                value={form.fixed_naira}
                onChange={(e) => setForm({ ...form, fixed_naira: e.target.value })}
                placeholder="50000.00"
              />
            </div>
          ) : (
            <div>
              <label htmlFor="rule-pct">Percentage (0.01 to 100)</label>
              <input
                id="rule-pct"
                required
                value={form.percent}
                onChange={(e) => setForm({ ...form, percent: e.target.value })}
                placeholder="25"
              />
            </div>
          )}

          {/* Custom Striped #33A7F5 Priority Slider (1..10) */}
          <PrioritySlider
            id="rule-priority-slider"
            value={form.priority}
            min={1}
            max={10}
            onChange={(nextPriority) => setForm({ ...form, priority: nextPriority })}
          />

          <UiButton type="submit" variant="primary" size="lg" withArrow disabled={busy || !form.destination_id}>
            {busy ? 'Creating...' : 'Save Draft Rule'}
          </UiButton>
        </form>
      </Modal>
    </div>
  );
}
