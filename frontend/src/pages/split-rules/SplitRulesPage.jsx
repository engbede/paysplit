import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiAlert, EmptyState, KycGateBanner, LoadingBlock } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { beneficiariesService } from '../../services/beneficiariesService';
import { dashboardService } from '../../services/dashboardService';
import { rulesService } from '../../services/rulesService';
import { walletsService } from '../../services/walletsService';
import {
  formatNairaFromKobo,
  formatPercentFromBps,
  formatUtcDateTime,
  nairaInputToKoboString,
  parseKobo,
  percentInputToBps,
} from '../../utils/kobo';

const RULE_BAR_COLORS = [
  '#2B9AF3', // Sky blue
  '#1CD8D2', // Teal cyan
  '#111827', // Charcoal black
  '#0E4D6E', // Deep ocean blue
  '#0F2A6B', // Royal navy
  '#38BDF8', // Light blue
];

function formatRuleDate(isoStr) {
  if (!isoStr) return 'Nov 21, 2025 | 12:00PM';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return formatUtcDateTime(isoStr);
  const datePart = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const timePart = d
    .toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
    .replace(' ', '');
  return `${datePart} | ${timePart}`;
}

export function SplitRulesPage({ navigate }) {
  const { user } = useAuth();
  const [rules, setRules] = useState([]);
  const [wallets, setWallets] = useState([]);
  const [beneficiaries, setBeneficiaries] = useState([]);
  const [summary, setSummary] = useState(null);
  const [statusFilter, setStatusFilter] = useState('ALL'); // 'ALL' | 'ACTIVE' | 'PAUSED'
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRows, setSelectedRows] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  // Create / Edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState(null);
  const [mobilePickerType, setMobilePickerType] = useState(null); // 'WALLET' | 'BENEFICIARY' | null
  const [ruleCreatedSuccess, setRuleCreatedSuccess] = useState(false);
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
      const [rRes, wRes, bRes, sRes] = await Promise.all([
        rulesService.list('ALL'),
        walletsService.list(),
        beneficiariesService.list(),
        dashboardService.getSummary().catch(() => null),
      ]);
      setRules(rRes.items || []);
      setWallets(wRes.items || []);
      setBeneficiaries(bRes.items || []);
      setSummary(sRes);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openCreate = () => {
    setEditingRule(null);
    setMobilePickerType(null);
    setRuleCreatedSuccess(false);
    const firstWallet = wallets[0]?.id || '';
    const firstBen = beneficiaries[0]?.id || '';
    const targetType = firstWallet ? 'WALLET' : 'BENEFICIARY';
    setForm({
      name: '',
      target_type: targetType,
      destination_id: targetType === 'WALLET' ? firstWallet : firstBen,
      allocation_type: 'FIXED',
      fixed_naira: '',
      percent: '20',
      priority: Math.min(10, rules.length + 1),
    });
    setModalOpen(true);
  };

  const openEditRule = (rule) => {
    setEditingRule(rule);
    setMobilePickerType(null);
    setRuleCreatedSuccess(false);
    setForm({
      name: rule.name || '',
      target_type: rule.target_type || 'WALLET',
      destination_id: rule.destination_id || '',
      allocation_type: rule.allocation_type || 'PERCENTAGE',
      fixed_naira: rule.fixed_amount_kobo ? String(Number(rule.fixed_amount_kobo) / 100) : '',
      percent: rule.percentage_bps ? String(Number(rule.percentage_bps) / 100) : '20',
      priority: rule.priority || 1,
    });
    setModalOpen(true);
  };

  const handleSaveRule = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const cleanFixed = String(form.fixed_naira || '').replace(/[₦,\s]/g, '');
      const cleanPct = String(form.percent || '').replace(/[%\s]/g, '');
      const payload = {
        name: form.name.trim(),
        target_type: form.target_type,
        destination_id: form.destination_id,
        allocation_type: form.allocation_type,
        priority: Number(form.priority),
      };
      if (form.allocation_type === 'FIXED') {
        payload.fixed_amount_kobo = nairaInputToKoboString(cleanFixed);
      } else {
        payload.percentage_bps = percentInputToBps(cleanPct);
      }
      if (editingRule) {
        await rulesService.update(editingRule.id, payload);
        setNotice('Split rule updated.');
      } else {
        const created = await rulesService.create(payload);
        if (user?.kyc_status === 'APPROVED' && created?.id) {
          try {
            await rulesService.confirm(created.id);
            setNotice('Split rule created and activated.');
          } catch {
            setNotice('Split rule created.');
          }
        } else {
          setNotice('Split rule saved as Draft. Complete KYC to activate automated execution.');
        }
      }
      const showMobileSuccess =
        typeof window !== 'undefined' && window.innerWidth <= 480 && !editingRule;
      if (showMobileSuccess) {
        setMobilePickerType(null);
        setRuleCreatedSuccess(true);
      } else {
        setModalOpen(false);
      }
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

  const walletMap = useMemo(() => {
    const map = {};
    wallets.forEach((w) => {
      map[w.id] = w;
    });
    return map;
  }, [wallets]);

  const benMap = useMemo(() => {
    const map = {};
    beneficiaries.forEach((b) => {
      map[b.id] = b;
    });
    return map;
  }, [beneficiaries]);

  const resolveDestinationLabel = useCallback(
    (rule) => {
      if (rule.destination_name) return rule.destination_name;
      if (rule.target_type === 'WALLET') {
        const w = walletMap[rule.destination_id];
        return w ? `${w.name} (wallet)` : 'Savings Wallet (wallet)';
      }
      const b = benMap[rule.destination_id];
      return b ? `${b.account_name || b.name} (${b.bank_name || 'Bank'})` : 'External Beneficiary';
    },
    [walletMap, benMap]
  );

  // Baseline & multi-segment allocation progress calculations
  const baselineStats = useMemo(() => {
    const receivedKobo = parseKobo(summary?.salary_received_kobo || '0');
    const clearingKobo = parseKobo(summary?.salary_clearing_balance_kobo || '0');
    const baselineKobo = receivedKobo > 0n ? receivedKobo : clearingKobo;
    const baselineNaira = Number(baselineKobo) / 100;

    const activeRules = rules.filter((r) => r.status === 'ACTIVE' || r.status === 'DRAFT');
    let totalAllocatedNaira = 0;

    const segments = activeRules.map((rule, idx) => {
      let ruleAmountNaira = 0;
      let pctShare = 0;
      if (rule.allocation_type === 'FIXED') {
        ruleAmountNaira = Number(parseKobo(rule.fixed_amount_kobo || '0')) / 100;
        pctShare = baselineNaira > 0 ? Math.min(100, (ruleAmountNaira / baselineNaira) * 100) : 12;
      } else {
        const pct = Number(rule.percentage_bps || 0) / 100;
        ruleAmountNaira = baselineNaira > 0 ? (baselineNaira * pct) / 100 : 0;
        pctShare = pct;
      }
      totalAllocatedNaira += ruleAmountNaira;
      const rawDest =
        rule.target_type === 'WALLET'
          ? walletMap[rule.destination_id]?.name || rule.name
          : benMap[rule.destination_id]?.account_name || benMap[rule.destination_id]?.name || rule.name;

      return {
        id: rule.id,
        label: rawDest,
        color: RULE_BAR_COLORS[idx % RULE_BAR_COLORS.length],
        widthPct: Math.max(4, pctShare),
        amountNaira: ruleAmountNaira,
      };
    });

    const rawAllocatedKobo = parseKobo(summary?.total_allocated_kobo || '0');
    const displayAllocatedKobo =
      rawAllocatedKobo > 0n ? rawAllocatedKobo : BigInt(Math.round(totalAllocatedNaira * 100));
    const displayRemainderKobo =
      baselineKobo >= displayAllocatedKobo ? baselineKobo - displayAllocatedKobo : 0n;

    const allocatedPct =
      baselineKobo > 0n
        ? Math.min(100, Math.round(Number((displayAllocatedKobo * 100n) / baselineKobo)))
        : Math.min(
            100,
            Math.round(segments.reduce((acc, s) => acc + s.widthPct, 0))
          );

    // Normalize segment widths so they fit within allocatedPct cleanly
    const sumSegWidth = segments.reduce((acc, s) => acc + s.widthPct, 0);
    const normalizedSegments =
      sumSegWidth > 0 && allocatedPct > 0
        ? segments.map((s) => ({
            ...s,
            renderPct: Math.max(3, (s.widthPct / sumSegWidth) * allocatedPct),
          }))
        : [];

    return {
      baselineKobo: String(baselineKobo),
      allocatedKobo: String(displayAllocatedKobo),
      remainderKobo: String(displayRemainderKobo),
      allocatedPct,
      segments: normalizedSegments,
      baselineNaira,
    };
  }, [summary, rules, walletMap, benMap]);

  const filteredRules = useMemo(() => {
    return rules.filter((r) => {
      if (statusFilter === 'ACTIVE' && r.status !== 'ACTIVE') return false;
      if (statusFilter === 'PAUSED' && r.status !== 'PAUSED' && r.status !== 'DRAFT') return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const dest = resolveDestinationLabel(r).toLowerCase();
        return r.name.toLowerCase().includes(q) || dest.includes(q);
      }
      return true;
    });
  }, [rules, statusFilter, searchQuery, resolveDestinationLabel]);

  const allChecked =
    filteredRules.length > 0 && filteredRules.every((r) => Boolean(selectedRows[r.id]));

  const toggleAllRows = () => {
    if (allChecked) {
      setSelectedRows({});
    } else {
      const next = {};
      filteredRules.forEach((r) => {
        next[r.id] = true;
      });
      setSelectedRows(next);
    }
  };

  if (loading) return <LoadingBlock label="Loading split rules..." />;

  const destOptions = form.target_type === 'WALLET' ? wallets : beneficiaries;
  const noDestinations = wallets.length === 0 && beneficiaries.length === 0;

  return (
    <div className="ps-page-shell">
      {/* Top Header, Breadcrumb & + Add New Rule CTA */}
      <div className="ps-page-top">
        <div>
          <h1 className="ps-page-title">Split Rules</h1>
          <nav className="ps-breadcrumb" aria-label="Breadcrumb">
            <button type="button" onClick={() => navigate('/dashboard')}>
              Dashboard
            </button>
            <span>/</span>
            <span>Split Rules</span>
          </nav>
        </div>

        <button
          type="button"
          className="ps-hero-btn-primary"
          disabled={noDestinations}
          onClick={openCreate}
        >
          <span>+ Add New Rule</span>
        </button>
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

      {/* Main Outer Card */}
      <div className="ps-dest-container">
        {/* Monthly Salary Baseline & Multi-Segment Allocation Progress Card */}
        <section className="ps-sr-baseline-card" aria-label="Monthly Salary Baseline">
          <div className="ps-sr-baseline-top">
            <div>
              <div className="ps-sr-cap">Monthly Salary Baseline</div>
              <div className="ps-sr-main-val">{formatNairaFromKobo(baselineStats.baselineKobo)}</div>
            </div>

            <div className="ps-sr-right-stats">
              <div>
                <div className="ps-sr-cap">Total Allocated</div>
                <strong className="ps-sr-sub-val">{formatNairaFromKobo(baselineStats.allocatedKobo)}</strong>
              </div>
              <div>
                <div className="ps-sr-cap">Spend Account Remainder</div>
                <strong className="ps-sr-sub-val green">
                  {formatNairaFromKobo(baselineStats.remainderKobo)}
                </strong>
              </div>
            </div>
          </div>

          <div className="ps-sr-progress-meta">
            <span>
              Allocation Progress: <strong>{baselineStats.allocatedPct}% of Salary</strong>
            </span>
            <span className="muted">{formatNairaFromKobo(baselineStats.remainderKobo)} unallocated</span>
          </div>

          {/* Multi-segment Striped Progress Bar */}
          <div className="ps-sr-multi-track" role="progressbar" aria-valuenow={baselineStats.allocatedPct}>
            {baselineStats.segments.map((seg) => (
              <div
                key={seg.id}
                className="ps-sr-multi-seg"
                style={{ width: `${seg.renderPct}%`, backgroundColor: seg.color }}
                title={`${seg.label}: ${Math.round(seg.renderPct)}%`}
              />
            ))}
          </div>

          {/* Color-coded Legend */}
          <div className="ps-sr-legend">
            {baselineStats.segments.map((seg) => (
              <span key={seg.id} className="ps-sr-legend-item">
                <span className="ps-sr-legend-dot" style={{ backgroundColor: seg.color }} />
                <span>{seg.label}</span>
              </span>
            ))}
            <span className="ps-sr-legend-item">
              <span className="ps-sr-legend-dot" style={{ backgroundColor: '#E5E7EB' }} />
              <span>Spend Balance</span>
            </span>
          </div>
        </section>

        {/* All Salary Rules Table Card */}
        <section className="ps-panel" aria-label="All Salary Rules">
          <div className="ps-panel-head" style={{ flexWrap: 'wrap', gap: '12px' }}>
            <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.05rem' }}>
              All Salary Rules
            </h2>

            <div className="ps-activity-tools">
              <div className="ps-search-box" style={{ width: 210 }}>
                <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                  <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
                <input
                  type="search"
                  placeholder="Search"
                  style={{ width: '100%' }}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>

              <div className="ps-filter-pills" role="tablist" aria-label="Filter rules">
                {[
                  ['ALL', 'All'],
                  ['ACTIVE', 'Active'],
                  ['PAUSED', 'Paused'],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === id}
                    className={`ps-filter-pill${statusFilter === id ? ' active' : ''}`}
                    onClick={() => setStatusFilter(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {filteredRules.length === 0 ? (
            <EmptyState
              title="No split rules found"
              description="Create priority-ordered percentage or fixed Naira rules to automate every payday."
              actionLabel={noDestinations ? 'Create Wallet First' : 'Add New Rule'}
              onAction={() => (noDestinations ? navigate('/wallets') : openCreate())}
            />
          ) : (
            <div className="desktop-table-wrap">
              <table className="ps-figma-table">
                <thead>
                  <tr>
                    <th style={{ width: 36 }}>
                      <input
                        type="checkbox"
                        aria-label="Select all rules"
                        checked={allChecked}
                        onChange={toggleAllRows}
                      />
                    </th>
                    <th>Rule Name</th>
                    <th>Destination</th>
                    <th>Method</th>
                    <th>Date Created</th>
                    <th>Allocated This Month</th>
                    <th style={{ textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRules.map((r) => {
                    const methodLabel =
                      r.allocation_type === 'FIXED'
                        ? formatNairaFromKobo(r.fixed_amount_kobo || '0')
                        : formatPercentFromBps(r.percentage_bps || 0);

                    const monthlyAllocKobo =
                      r.allocation_type === 'FIXED'
                        ? r.fixed_amount_kobo || '0'
                        : baselineStats.baselineNaira > 0
                          ? String(
                              Math.round(
                                ((baselineStats.baselineNaira * (Number(r.percentage_bps || 0) / 100)) /
                                  100) *
                                  100
                              )
                            )
                          : '0';

                    return (
                      <tr key={r.id}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.name}`}
                            checked={Boolean(selectedRows[r.id])}
                            onChange={(e) =>
                              setSelectedRows((prev) => ({
                                ...prev,
                                [r.id]: e.target.checked,
                              }))
                            }
                          />
                        </td>
                        <td>
                          <strong style={{ color: '#0B121E' }}>{r.name}</strong>
                        </td>
                        <td style={{ color: '#111827' }}>{resolveDestinationLabel(r)}</td>
                        <td style={{ color: '#111827' }}>{methodLabel}</td>
                        <td className="muted">{formatRuleDate(r.created_at)}</td>
                        <td>
                          <strong style={{ color: '#0B121E' }}>
                            {formatNairaFromKobo(monthlyAllocKobo)}
                          </strong>
                        </td>
                        <td>
                          <div className="ps-sr-actions">
                            {r.status === 'DRAFT' ? (
                              <button
                                type="button"
                                className="ps-sr-icon-btn"
                                title="Activate rule"
                                aria-label="Activate rule"
                                disabled={busy}
                                onClick={() =>
                                  runRuleAction(() => rulesService.confirm(r.id), 'Rule activated.')
                                }
                              >
                                <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                                  <polygon points="6,4 16,10 6,16" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                                </svg>
                              </button>
                            ) : r.status === 'ACTIVE' ? (
                              <button
                                type="button"
                                className="ps-sr-icon-btn"
                                title="Pause rule"
                                aria-label="Pause rule"
                                disabled={busy}
                                onClick={() =>
                                  runRuleAction(() => rulesService.pause(r.id), 'Rule paused.')
                                }
                              >
                                <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                                  <rect x="5" y="4" width="3.5" height="12" rx="1" stroke="currentColor" strokeWidth="1.6" />
                                  <rect x="11.5" y="4" width="3.5" height="12" rx="1" stroke="currentColor" strokeWidth="1.6" />
                                </svg>
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="ps-sr-icon-btn"
                                title="Resume rule"
                                aria-label="Resume rule"
                                disabled={busy}
                                onClick={() =>
                                  runRuleAction(() => rulesService.resume(r.id), 'Rule resumed.')
                                }
                              >
                                <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                                  <polygon points="6,4 16,10 6,16" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                                </svg>
                              </button>
                            )}

                            <button
                              type="button"
                              className="ps-sr-icon-btn"
                              title="Edit rule"
                              aria-label="Edit rule"
                              disabled={busy}
                              onClick={() => openEditRule(r)}
                            >
                              <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                                <path
                                  d="M11 4H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9M14.5 2.5a2.1 2.1 0 0 1 3 3L10 13l-4 1 1-4 7.5-7.5Z"
                                  stroke="currentColor"
                                  strokeWidth="1.5"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            </button>

                            <button
                              type="button"
                              className="ps-sr-icon-btn danger"
                              title="Remove rule"
                              aria-label="Remove rule"
                              disabled={busy}
                              onClick={() =>
                                runRuleAction(() => rulesService.archive(r.id), 'Rule removed.')
                              }
                            >
                              <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                                <path
                                  d="M3.5 5.5h13M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5m-6 0v10A1.5 1.5 0 0 0 7.5 17h5a1.5 1.5 0 0 0 1.5-1.5v-10"
                                  stroke="currentColor"
                                  strokeWidth="1.5"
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
              Showing {filteredRules.length} of {rules.length} activity entries
            </span>
          </div>
        </section>
      </div>

      {/* Figma Create / Edit Split Rule Modal */}
      {modalOpen && (
        <div
          className="ps-create-wallet-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalOpen(false);
          }}
        >
          <div
            className="ps-create-rule-card fade-in"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-split-rule-title"
          >
            <div className="ps-create-wallet-wave" aria-hidden="true" />
            <button
              type="button"
              className="ps-create-wallet-close"
              aria-label="Close modal"
              onClick={() => setModalOpen(false)}
            >
              &times;
            </button>

            <h2 id="create-split-rule-title" className="ps-create-rule-title">
              {editingRule ? 'Edit Split Rule' : 'Create Split Rule'}
            </h2>
            <p className="ps-create-rule-sub">
              Configure automatic distribution of incoming funds according
            </p>

            <form onSubmit={handleSaveRule} className="ps-cr-form">
              {/* Row 1: Rule Name * | Priority */}
              <div className="ps-create-wallet-grid">
                <div className="kyc-field">
                  <label htmlFor="rule-name">Rule Name *</label>
                  <input
                    id="rule-name"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="e.g Payment for gbese"
                  />
                </div>

                <div className="kyc-field">
                  <label htmlFor="rule-priority-select">Priority</label>
                  <select
                    id="rule-priority-select"
                    value={form.priority}
                    onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })}
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => (
                      <option key={num} value={num}>
                        {num}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Row 2: Destination Type * Radio Cards */}
              <div className="kyc-field">
                <label>Destination Type *</label>
                <div className="ps-cr-dest-cards" role="radiogroup" aria-label="Destination Type">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={form.target_type === 'WALLET'}
                    className={`ps-cr-dest-card${form.target_type === 'WALLET' ? ' active' : ''}`}
                    onClick={() =>
                      setForm({
                        ...form,
                        target_type: 'WALLET',
                        destination_id: wallets[0]?.id || '',
                      })
                    }
                  >
                    <span className="ps-cr-dest-icon" aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                        <path
                          d="M6 7V6a4 4 0 0 1 8 0v1h1.5A1.5 1.5 0 0 1 17 8.5v7A1.5 1.5 0 0 1 15.5 17h-11A1.5 1.5 0 0 1 3 15.5v-7A1.5 1.5 0 0 1 4.5 7H6Z"
                          stroke="currentColor"
                          strokeWidth="1.6"
                        />
                        <circle cx="10" cy="12" r="1.4" fill="currentColor" />
                      </svg>
                    </span>
                    <div className="ps-cr-dest-text">
                      <strong>Move to Wallet</strong>
                      <span>Internal budget, savings acc..</span>
                    </div>
                    <span className="ps-cr-radio-dot" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={form.target_type === 'BENEFICIARY'}
                    className={`ps-cr-dest-card${form.target_type === 'BENEFICIARY' ? ' active' : ''}`}
                    onClick={() =>
                      setForm({
                        ...form,
                        target_type: 'BENEFICIARY',
                        destination_id: beneficiaries[0]?.id || '',
                      })
                    }
                  >
                    <span className="ps-cr-dest-icon" aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                        <circle cx="10" cy="6" r="2.2" stroke="currentColor" strokeWidth="1.6" />
                        <circle cx="5" cy="14" r="2" stroke="currentColor" strokeWidth="1.6" />
                        <circle cx="15" cy="14" r="2" stroke="currentColor" strokeWidth="1.6" />
                        <path d="M8.5 7.8 6.3 12.2M11.5 7.8l2.2 4.4" stroke="currentColor" strokeWidth="1.5" />
                      </svg>
                    </span>
                    <div className="ps-cr-dest-text">
                      <strong>Send to Beneficiary</strong>
                      <span>External bank payout</span>
                    </div>
                    <span className="ps-cr-radio-dot" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Row 3: Select Wallet * / Select Beneficiary * */}
              <div className="kyc-field">
                <label htmlFor="rule-dest">
                  {form.target_type === 'WALLET' ? 'Select Wallet *' : 'Select Beneficiary *'}
                </label>

                {/* Mobile Bottom-Sheet Picker Trigger (<= 480px) */}
                <button
                  type="button"
                  className="ps-mobile-sr-picker-trigger"
                  onClick={() => setMobilePickerType(form.target_type)}
                >
                  <span>
                    {(() => {
                      if (!form.destination_id) {
                        return form.target_type === 'WALLET'
                          ? 'Choose Wallet'
                          : 'Choose Beneficiary';
                      }
                      if (form.target_type === 'WALLET') {
                        const w = walletMap[form.destination_id];
                        return w ? w.name : 'Choose Wallet';
                      }
                      const b = benMap[form.destination_id];
                      return b ? b.account_name || b.name : 'Choose Beneficiary';
                    })()}
                  </span>
                  <span aria-hidden="true">&#8964;</span>
                </button>

                {/* Desktop Native Select (> 480px) */}
                <select
                  id="rule-dest"
                  className="ps-desktop-sr-select"
                  required
                  value={form.destination_id}
                  onChange={(e) => setForm({ ...form, destination_id: e.target.value })}
                >
                  {destOptions.length === 0 ? (
                    <option value="">
                      {form.target_type === 'WALLET'
                        ? 'No wallets available — create a wallet first'
                        : 'No beneficiaries available — add a beneficiary first'}
                    </option>
                  ) : (
                    destOptions.map((d) => (
                      <option key={d.id} value={d.id}>
                        {form.target_type === 'WALLET'
                          ? `${d.name} (current bal: ${formatNairaFromKobo(d.balance_kobo || '0')})`
                          : `${d.account_name || d.name} (${d.bank_name || 'Bank'})`}
                      </option>
                    ))
                  )}
                </select>
              </div>

              {/* Row 4: Allocation Method & Value * */}
              <div className="kyc-field">
                <label>Allocation Method &amp; Value *</label>
                <div className="ps-filter-pills" style={{ alignSelf: 'flex-start', marginBottom: '8px' }}>
                  <button
                    type="button"
                    className={`ps-filter-pill${form.allocation_type === 'FIXED' ? ' active' : ''}`}
                    onClick={() => setForm({ ...form, allocation_type: 'FIXED' })}
                  >
                    Fix Amount (₦)
                  </button>
                  <button
                    type="button"
                    className={`ps-filter-pill${form.allocation_type === 'PERCENTAGE' ? ' active' : ''}`}
                    onClick={() => setForm({ ...form, allocation_type: 'PERCENTAGE' })}
                  >
                    Percentage (%)
                  </button>
                </div>

                {form.allocation_type === 'FIXED' ? (
                  <input
                    id="rule-fixed"
                    required
                    value={form.fixed_naira}
                    onChange={(e) => setForm({ ...form, fixed_naira: e.target.value })}
                    placeholder="e.g ₦30,000"
                  />
                ) : (
                  <input
                    id="rule-pct"
                    required
                    value={form.percent}
                    onChange={(e) => setForm({ ...form, percent: e.target.value })}
                    placeholder="e.g 20%"
                  />
                )}
              </div>

              <button
                type="submit"
                className="ps-cr-submit-btn"
                disabled={busy || !form.destination_id}
              >
                {busy
                  ? 'Saving...'
                  : editingRule
                    ? 'Save Split Rule'
                    : 'Activate Split Rule'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Mobile Overlay: Choose Beneficiary / Choose Wallet Picker Sheet (Screenshot 161320 Left & Center) */}
      {modalOpen && mobilePickerType && (
        <div
          className="ps-create-wallet-backdrop ps-sr-subsheet-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobilePickerType(null);
          }}
        >
          <div
            className="ps-create-wallet-card ps-sr-picker-sheet fade-in"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sr-picker-sheet-title"
          >
            <div className="ps-create-wallet-wave" aria-hidden="true" />
            <button
              type="button"
              className="ps-create-wallet-close"
              aria-label="Close picker"
              onClick={() => setMobilePickerType(null)}
            >
              &times;
            </button>

            <h2 id="sr-picker-sheet-title" className="ps-sr-picker-title">
              {mobilePickerType === 'BENEFICIARY' ? 'Choose Beneficiary' : 'Choose Wallet'}
            </h2>
            <p className="ps-sr-picker-sub">
              {mobilePickerType === 'BENEFICIARY'
                ? 'Select the beneficiary you want to add to the split rule'
                : 'Select the wallet you want to add to the split rule'}
            </p>

            <div className="ps-sr-picker-list">
              {mobilePickerType === 'BENEFICIARY' ? (
                beneficiaries.length === 0 ? (
                  <p className="ps-sr-picker-empty">
                    No beneficiaries saved yet. Add a beneficiary first.
                  </p>
                ) : (
                  beneficiaries.map((b) => {
                    const selected = form.destination_id === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        className={`ps-sr-picker-item${selected ? ' selected' : ''}`}
                        onClick={() => {
                          setForm({ ...form, target_type: 'BENEFICIARY', destination_id: b.id });
                          setMobilePickerType(null);
                        }}
                      >
                        <div className="ps-sr-picker-ben-info">
                          <strong>{b.account_name || b.name}</strong>
                          <span>{b.bank_name || 'Bank'}</span>
                        </div>
                        <span className="ps-sr-picker-chev" aria-hidden="true">
                          &rsaquo;
                        </span>
                      </button>
                    );
                  })
                )
              ) : wallets.length === 0 ? (
                <p className="ps-sr-picker-empty">
                  No wallets created yet. Create a wallet first.
                </p>
              ) : (
                wallets.map((w, idx) => {
                  const selected = form.destination_id === w.id;
                  let swatchColor = ['#16A34A', '#B91C1C', '#289CF4', '#F97316'][idx % 4];
                  try {
                    const colorMap = JSON.parse(localStorage.getItem('paysplit_wallet_colors') || '{}');
                    const cId = colorMap[w.id];
                    if (cId === 'green') swatchColor = '#16A34A';
                    else if (cId === 'red' || cId === 'rose') swatchColor = '#B91C1C';
                    else if (cId === 'blue') swatchColor = '#289CF4';
                    else if (cId === 'orange') swatchColor = '#F97316';
                    else if (cId === 'purple') swatchColor = '#9333EA';
                  } catch {
                    // ignore storage errors
                  }
                  return (
                    <button
                      key={w.id}
                      type="button"
                      className={`ps-sr-picker-item wallet${selected ? ' selected' : ''}`}
                      onClick={() => {
                        setForm({ ...form, target_type: 'WALLET', destination_id: w.id });
                        setMobilePickerType(null);
                      }}
                    >
                      <div className="ps-sr-picker-wallet-left">
                        <span
                          className="ps-sr-picker-swatch"
                          style={{ backgroundColor: swatchColor }}
                          aria-hidden="true"
                        />
                        <strong>{w.name}</strong>
                      </div>
                      <span className="ps-sr-picker-chev" aria-hidden="true">
                        &rsaquo;
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mobile Overlay: Split Rule Created Success Sheet (Screenshot 161320 Right) */}
      {modalOpen && ruleCreatedSuccess && (
        <div
          className="ps-create-wallet-backdrop ps-sr-subsheet-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setRuleCreatedSuccess(false);
              setModalOpen(false);
            }
          }}
        >
          <div
            className="ps-create-wallet-card ps-wallet-success-sheet fade-in"
            role="dialog"
            aria-modal="true"
            aria-labelledby="split-rule-created-title"
          >
            <div className="ps-wallet-success-sunburst" aria-hidden="true">
              <div className="ps-wallet-success-badge">
                <svg width="30" height="30" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M5 13l4 4L19 7"
                    stroke="#FFFFFF"
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            </div>

            <h2 id="split-rule-created-title" className="ps-wallet-success-title">
              Split Rule Created
            </h2>
            <p className="ps-wallet-success-sub">
              Your split rule has been created successfully!
            </p>

            <div className="ps-create-wallet-actions">
              <button
                type="button"
                className="ps-cw-btn-save"
                onClick={() => {
                  setRuleCreatedSuccess(false);
                  setModalOpen(false);
                }}
              >
                Close
              </button>
              <button
                type="button"
                className="ps-cw-btn-rule"
                onClick={() => {
                  setRuleCreatedSuccess(false);
                  setModalOpen(false);
                  navigate('/dashboard');
                }}
              >
                Go Home
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
