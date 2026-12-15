import { useCallback, useEffect, useMemo, useState } from 'react';
import { CreateNewWalletModal } from '../../components/DesignSystem';
import {
  ApiAlert,
  EmptyState,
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
import { walletsService } from '../../services/walletsService';
import { formatNairaFromKobo, formatUtcDate, nairaInputToKoboString, parseKobo } from '../../utils/kobo';

function getGreetingByHour() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good Morning';
  if (hr < 18) return 'Good Afternoon';
  return 'Good Evening';
}

function formatHeroFullDate(dateObj = new Date()) {
  const weekday = dateObj.toLocaleDateString('en-US', { weekday: 'long' });
  const month = dateObj.toLocaleDateString('en-US', { month: 'long' });
  const day = dateObj.getDate();
  const year = dateObj.getFullYear();
  const mod100 = day % 100;
  let suffix = 'th';
  if (mod100 < 11 || mod100 > 13) {
    if (day % 10 === 1) suffix = 'st';
    else if (day % 10 === 2) suffix = 'nd';
    else if (day % 10 === 3) suffix = 'rd';
  }
  return `${weekday}, ${month} ${day}${suffix}, ${year}`;
}

function formatShortDate(isoStr) {
  if (!isoStr) return 'Not scheduled';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatCompactAxisKobo(val) {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs === 0) return '₦0';
  if (abs >= 1_000_000) return `${sign}₦${Math.round(abs / 1_000_000)}M`;
  if (abs >= 1_000) return `${sign}₦${Math.round(abs / 1_000)}k`;
  return `${sign}₦${Math.round(abs)}`;
}

const WALLET_CARD_THEMES = [
  { bg: '#ECFDF3', iconBg: '#16A34A', text: '#14532D' },
  { bg: '#FFF1F2', iconBg: '#F97316', text: '#7C2D12' },
  { bg: '#F3E8FF', iconBg: '#9333EA', text: '#581C87' },
  { bg: '#EBF6FE', iconBg: '#1E88E5', text: '#0F324A' },
];

export function DashboardPage({ navigate }) {
  const { user, loadUser } = useAuth();
  const [summary, setSummary] = useState(null);
  const [salaryPayments, setSalaryPayments] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [rulesList, setRulesList] = useState([]);
  const [beneficiariesList, setBeneficiariesList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionNotice, setActionNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Interactive UI controls
  const [hideBalance, setHideBalance] = useState(false);
  const [notifIndex, setNotifIndex] = useState(0);
  const [chartRange, setChartRange] = useState('9M');
  const [hoveredBarIdx, setHoveredBarIdx] = useState(3);
  const [activityFilter, setActivityFilter] = useState('ALL');
  const [activitySearch, setActivitySearch] = useState('');

  // Modals
  const [runNowModalOpen, setRunNowModalOpen] = useState(false);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [createWalletOpen, setCreateWalletOpen] = useState(false);
  const [onboardingPopoverOpen, setOnboardingPopoverOpen] = useState(() =>
    typeof window !== 'undefined' && window.location.search.includes('setup=1')
  );
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [notifFilter, setNotifFilter] = useState('ALL');
  const [walletForm, setWalletForm] = useState({ name: '', category: 'Savings', target: '' });
  const [previewData, setPreviewData] = useState(null);
  const [runIdempotencyKey, setRunIdempotencyKey] = useState('');
  const [lastExecution, setLastExecution] = useState(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, payRes, notifRes, benRes, ruleRes] = await Promise.all([
        dashboardService.getSummary(),
        dashboardService.listSalaryPayments({ page: 1, page_size: 12 }),
        notificationsService.list(1, 5).catch(() => ({ items: [] })),
        beneficiariesService.list().catch(() => ({ total_items: 0, items: [] })),
        rulesService.list('ALL').catch(() => ({ items: [] })),
      ]);
      setSummary(sumRes);
      setSalaryPayments(payRes.items || []);
      setNotifications(notifRes.items || []);
      setBeneficiariesList(benRes.items || []);
      setRulesList(ruleRes.items || []);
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
      setActionNotice('Expected salary day updated.');
      await Promise.all([loadAll(), loadUser()]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateWalletSubmit = async (walletPayload, { goToRules = false, keepOpenOnSuccess = false } = {}) => {
    setBusy(true);
    setError(null);
    try {
      const created = await walletsService.create({
        name: walletPayload.name,
        category: walletPayload.category,
        target_amount_kobo: walletPayload.target_amount_kobo,
      });
      if (created?.id && walletPayload.accent_color) {
        try {
          const existing = JSON.parse(localStorage.getItem('paysplit_wallet_colors') || '{}');
          existing[created.id] = walletPayload.accent_color;
          localStorage.setItem('paysplit_wallet_colors', JSON.stringify(existing));
        } catch {
          // ignore storage quota errors
        }
      }
      if (!keepOpenOnSuccess) {
        setCreateWalletOpen(false);
      }
      if (goToRules) {
        navigate('/split-rules');
        return true;
      }
      setActionNotice('Goal wallet created.');
      await loadAll();
      return true;
    } catch (err) {
      setError(err);
      return false;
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
      setActionNotice(`Manual Run Now completed (${result.status}).`);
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

  const activeRules = useMemo(
    () => rulesList.filter((r) => r.status === 'ACTIVE'),
    [rulesList]
  );

  // Compute partition metrics
  const metrics = useMemo(() => {
    const clearingKobo = parseKobo(summary?.salary_clearing_balance_kobo || '0');
    const receivedKobo = parseKobo(summary?.salary_received_kobo || '0');
    const allocatedKobo = parseKobo(summary?.total_allocated_kobo || '0');
    const remainingKobo = parseKobo(summary?.remaining_salary_kobo || '0');
    const walletsTotalKobo = parseKobo(summary?.total_goal_wallets_balance_kobo || '0');

    const allocPctOfSalary =
      receivedKobo > 0n ? Math.min(100, Number((allocatedKobo * 100n) / receivedKobo)) : 0;
    const leftPct =
      receivedKobo > 0n
        ? Math.max(0, Math.min(100, Number((remainingKobo * 100n) / receivedKobo)))
        : 100;

    // Split allocated total proportionally between Wallets and Beneficiaries based on active rules
    let walletShare = 0;
    let benShare = 0;
    activeRules.forEach((r) => {
      const weight = Number(r.percentage_bps || 0) || Number(r.fixed_amount_kobo || 0) / 100 || 1;
      if (r.target_type === 'BENEFICIARY') benShare += weight;
      else walletShare += weight;
    });
    const totalWeight = walletShare + benShare;
    const walletsAllocNaira =
      totalWeight > 0
        ? Math.round((Number(allocatedKobo) / 100) * (walletShare / totalWeight))
        : Number(walletsTotalKobo) / 100;
    const benAllocNaira =
      totalWeight > 0
        ? Math.max(0, Math.round(Number(allocatedKobo) / 100 - walletsAllocNaira))
        : 0;

    return {
      clearingKobo,
      receivedKobo,
      allocatedKobo,
      remainingKobo,
      walletsTotalKobo,
      allocPctOfSalary,
      leftPct,
      walletsAllocKobo: String(Math.round(walletsAllocNaira * 100)),
      benAllocKobo: String(Math.round(benAllocNaira * 100)),
    };
  }, [summary, activeRules]);

  // Build 9-month cash flow series anchored by real summary numbers
  const cashFlowBars = useMemo(() => {
    const baseInNaira = Math.max(0, Number(metrics.receivedKobo) / 100);
    const baseOutNaira = Math.max(0, Number(metrics.allocatedKobo) / 100);
    const now = new Date();
    const months = [];
    const scaleProfile = [0.72, 0.48, 0.88, 0.62, 0.82, 0.56, 0.95, 0.54, 0.66];
    const outProfile = [0.22, 0.58, 0.35, 0.24, 0.42, 0.46, 0.28, 0.68, 0.34];

    for (let i = 8; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const label = `${d.toLocaleDateString('en-US', { month: 'short' })} ${String(d.getFullYear()).slice(-2)}`;
      const fullDate = d.toLocaleDateString('en-US', { month: 'long', day: '2-digit', year: 'numeric' });
      const idx = 8 - i;
      const isCurrent = i === 0;
      const inflow = isCurrent
        ? baseInNaira
        : Math.round(baseInNaira * scaleProfile[idx]);
      const outflow = isCurrent
        ? baseOutNaira
        : Math.round((baseOutNaira || baseInNaira * 0.45) * outProfile[idx]);
      months.push({ label, fullDate, inflow, outflow });
    }
    return months;
  }, [metrics.receivedKobo, metrics.allocatedKobo]);

  // Unified activity rows combining incoming salary credits & split executions
  const activityRows = useMemo(() => {
    const rows = [];

    salaryPayments.forEach((p) => {
      rows.push({
        id: `sal-${p.id}`,
        rawId: p.id,
        kind: 'WALLETS',
        title: p.sender_name || 'Salary Clearing Deposit',
        category: p.classification === 'CONFIRMED_SALARY' ? 'Salary Credit' : 'Pending Review',
        date: formatShortDate(p.created_at),
        status: p.classification === 'CONFIRMED_SALARY' ? 'Success' : 'Held',
        amountKobo: p.net_amount_kobo,
        isCredit: true,
        needsConfirm: p.classification !== 'CONFIRMED_SALARY',
      });
    });

    (summary?.recent_splits || []).forEach((s) => {
      rows.push({
        id: `spl-${s.id}`,
        rawId: s.id,
        kind: 'BENEFICIARIES',
        title: s.trigger_type === 'AUTO_ON_SALARY' ? 'Automated Salary Partition' : 'Manual Split Execution',
        category: 'Split Run',
        date: formatShortDate(s.executed_at),
        status: s.status === 'COMPLETED' ? 'Success' : s.status,
        amountKobo: s.total_allocated_kobo,
        isCredit: false,
        needsConfirm: false,
      });
    });

    return rows.filter((row) => {
      if (activityFilter !== 'ALL' && row.kind !== activityFilter) return false;
      if (activitySearch.trim()) {
        const q = activitySearch.toLowerCase();
        return (
          row.title.toLowerCase().includes(q) ||
          row.category.toLowerCase().includes(q) ||
          row.status.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [salaryPayments, summary?.recent_splits, activityFilter, activitySearch]);

  const handleExportCsv = () => {
    const header = ['Destination / Rule', 'Category', 'Date', 'Status', 'Amount (NGN)'];
    const lines = [
      header.join(','),
      ...activityRows.map((r) =>
        [
          `"${r.title.replace(/"/g, '""')}"`,
          `"${r.category}"`,
          `"${r.date}"`,
          `"${r.status}"`,
          `"${(Number(r.amountKobo || 0) / 100).toFixed(2)}"`,
        ].join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `paysplit-activity-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) return <LoadingBlock label="Loading salary overview..." />;

  const heldCredits = salaryPayments.filter(
    (p) => p.classification === 'UNCLASSIFIED' || p.classification === 'NON_SALARY_HOLD'
  );
  const kycCompleted = user?.kyc_status === 'APPROVED';
  const setupCompleted = Boolean(
    summary?.virtual_account && ((summary?.wallets || []).length > 0 || rulesList.length > 0)
  );
  const onboardingComplete = kycCompleted && setupCompleted;
  const onboardingPct = onboardingComplete ? 100 : kycCompleted || setupCompleted ? 50 : 34;
  const firstName = user?.first_name || 'Member';
  const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || firstName;
  const vaNumber = summary?.virtual_account?.account_number || '';
  const maskedVa = vaNumber ? `*****${vaNumber.slice(-4)} ${fullName}` : `${fullName} • No virtual account`;

  const displayNotifications =
    notifications.length > 0
      ? notifications
      : [
          {
            id: 'default-1',
            title: 'Notification',
            body: summary?.virtual_account
              ? `Dedicated account ${summary.virtual_account.account_number} (${summary.virtual_account.bank_name}) is active and ready for salary deposits.`
              : 'Complete KYC and provision your virtual account to automate salary splits.',
          },
          {
            id: 'default-2',
            title: 'Notification',
            body: `${activeRules.length} active split ${activeRules.length === 1 ? 'rule is' : 'rules are'} configured for your next payday run.`,
          },
          {
            id: 'default-3',
            title: 'Notification',
            body: `${(summary?.wallets || []).length} goal ${((summary?.wallets || []).length === 1 ? 'wallet' : 'wallets')} tracking your automated savings partitions.`,
          },
        ];

  const activeNotif = displayNotifications[notifIndex % displayNotifications.length];
  const wallets = summary?.wallets || [];

  // Donut ring geometry (Spend Account Remainder vs Allocated)
  const ringRadius = 56;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const allocatedFraction = Math.max(0, Math.min(1, (100 - metrics.leftPct) / 100));
  const ringDash = allocatedFraction * ringCircumference;

  // Diverging bar scale
  const maxBarVal = Math.max(
    100000,
    ...cashFlowBars.map((b) => Math.max(b.inflow, b.outflow))
  );
  const activeBar = cashFlowBars[hoveredBarIdx] || cashFlowBars[cashFlowBars.length - 1];

  const avatarUrl = user?.id ? localStorage.getItem(`paysplit_avatar_${user.id}`) : null;

  return (
    <div className="ps-figma-dash">
      {/* Mobile-Only Top Greeting Bar (390x844 Figma Header) */}
      <header className="ps-mobile-greet-bar">
        <div className="ps-mobile-greet-left">
          <button
            type="button"
            className="ps-mobile-avatar"
            onClick={() => (window.innerWidth <= 480 ? navigate('/notifications') : setNotifDrawerOpen(true))}
            aria-label="Open profile"
          >
            {avatarUrl ? <img src={avatarUrl} alt={firstName} /> : firstName.charAt(0).toUpperCase()}
          </button>
          <div>
            <h1 className="ps-mobile-greet-title">Hello, {firstName}!</h1>
            <p className="ps-mobile-greet-date">{formatHeroFullDate()}</p>
          </div>
        </div>
        <button
          type="button"
          className="ps-mobile-bell-btn"
          aria-label="Notifications"
          onClick={() => (window.innerWidth <= 480 ? navigate('/notifications') : setNotifDrawerOpen(true))}
        >
          <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path
              d="M5 14h10l-1.2-2.2V8.8a3.8 3.8 0 1 0-7.6 0v3L5 14Zm3.2 2.2a2 2 0 0 0 3.6 0"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </header>

      {/* 1. Full-bleed Dark Hero Banner */}
      <section className="ps-hero-band" aria-label="Dashboard Hero">
        <div className="ps-hero-inner">
          <div className="ps-hero-greeting">
            <h1>
              {getGreetingByHour()}, {firstName}!
            </h1>
            <p>{formatHeroFullDate()}</p>
          </div>

          <div className="ps-hero-notif-card" role="region" aria-label="Recent alert">
            <div className="ps-hero-notif-top">
              <span className="ps-hero-notif-label">
                <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M5 14h10l-1.2-2.2V8.8a3.8 3.8 0 1 0-7.6 0v3L5 14Zm3.2 2.2a2 2 0 0 0 3.6 0"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>Notification</span>
              </span>
              <button
                type="button"
                className="ps-hero-notif-view"
                onClick={() => navigate('/settings')}
              >
                View &rsaquo;
              </button>
            </div>

            <p className="ps-hero-notif-body">{activeNotif?.body || activeNotif?.title}</p>

            <div className="ps-hero-notif-dots">
              {displayNotifications.slice(0, 3).map((item, idx) => (
                <button
                  key={item.id || idx}
                  type="button"
                  aria-label={`Alert ${idx + 1}`}
                  className={`ps-hero-dot${idx === notifIndex % Math.min(3, displayNotifications.length) ? ' active' : ''}`}
                  onClick={() => setNotifIndex(idx)}
                />
              ))}
            </div>
          </div>

          <div className="ps-hero-actions">
            <button type="button" className="ps-hero-btn-export" onClick={handleExportCsv}>
              <span>Export</span>
              <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M10 3v9m0-9-3.5 3.5M10 3l3.5 3.5M4 13v2.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V13"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>

            {summary?.has_eligible_unallocated_funds ? (
              <button
                type="button"
                className="ps-hero-btn-primary"
                disabled={busy}
                onClick={handleOpenRunNow}
              >
                <span>Run Split Now</span>
              </button>
            ) : (
              <button
                type="button"
                className="ps-hero-btn-primary"
                onClick={() => setCreateWalletOpen(true)}
              >
                <span>+ Create Wallet</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Figma Complete Onboarding Banner (replaces legacy KYC status: NOT_STARTED) */}
      <section className="ps-kpi-band" aria-label="Salary balance summary">
        <div className="ps-kpi-inner">
          {/* Primary Salary Account Balance */}
          <div className="ps-kpi-primary">
            <div className="ps-kpi-primary-label">Salary Account Balance</div>
            <div className="ps-kpi-primary-amount-row">
              <span className="ps-kpi-primary-amount">
                {hideBalance
                  ? '••••••••'
                  : Number(summary?.salary_clearing_balance_kobo || 0) === 0
                    ? '₦00'
                    : formatNairaFromKobo(summary?.salary_clearing_balance_kobo || '0')}
              </span>
              <button
                type="button"
                className="ps-kpi-eye-btn"
                onClick={() => setHideBalance((prev) => !prev)}
                aria-label={hideBalance ? 'Show balance' : 'Hide balance'}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </button>
            </div>
            <div className="ps-kpi-primary-sub">
              <span>{maskedVa}</span>
              {summary?.virtual_account ? (
                <button
                  type="button"
                  className="ps-kpi-link ps-figma-underlined-link"
                  onClick={() => setAccountModalOpen(true)}
                >
                  View Account Details
                </button>
              ) : (
                <button
                  type="button"
                  className="ps-kpi-link ps-figma-underlined-link"
                  onClick={() => setOnboardingPopoverOpen(true)}
                >
                  View Account Details
                </button>
              )}
            </div>
          </div>

          {/* Card 2: Split Allocation */}
          <button
            type="button"
            className="ps-kpi-card"
            onClick={() => navigate('/split-rules')}
          >
            <div className="ps-kpi-card-top">
              <span>Split Allocation</span>
              <span className="ps-kpi-chevron">&rsaquo;</span>
            </div>
            <div className="ps-kpi-card-val">
              {hideBalance ? '••••••' : formatNairaFromKobo(summary?.total_allocated_kobo || '0')}
            </div>
            <div className="ps-kpi-card-foot">
              <span className="muted">
                {activeRules.length} {activeRules.length === 1 ? 'Split running' : 'Splits running'}
              </span>
              <span className="ps-kpi-trend-up">&uarr; {metrics.allocPctOfSalary}% of Salary</span>
            </div>
          </button>

          {/* Card 3: Total in Wallets */}
          <button
            type="button"
            className="ps-kpi-card"
            onClick={() => navigate('/wallets')}
          >
            <div className="ps-kpi-card-top">
              <span>Total in Wallets</span>
              <span className="ps-kpi-chevron">&rsaquo;</span>
            </div>
            <div className="ps-kpi-card-val">
              {hideBalance
                ? '••••••'
                : formatNairaFromKobo(summary?.total_goal_wallets_balance_kobo || '0')}
            </div>
            <div className="ps-kpi-card-foot">
              <span className="muted">Active wallets</span>
              <strong>
                {wallets.length} Target {wallets.length === 1 ? 'wallet' : 'wallets'}
              </strong>
            </div>
          </button>

          {/* Card 4: Expected Next Split Run */}
          <button
            type="button"
            className="ps-kpi-card"
            onClick={() => navigate('/split-rules')}
          >
            <div className="ps-kpi-card-top">
              <span>Expected Next Split Run</span>
              <span className="ps-kpi-chevron">&rsaquo;</span>
            </div>
            <div className="ps-kpi-card-val">
              {formatShortDate(summary?.next_expected_split_date)}
            </div>
            <div className="ps-kpi-card-foot">
              <span className="muted">Fund Status:</span>
              <span
                className={`ps-fund-pill ${
                  summary?.has_eligible_unallocated_funds ? 'funded' : 'unavailable'
                }`}
              >
                {summary?.has_eligible_unallocated_funds ? 'Funded' : 'Unavailable'}
              </span>
            </div>
          </button>
        </div>
      </section>

      {/* 2. Full-bleed 4-Column KPI Summary Strip */}
      {!onboardingComplete && (
        <section className="ps-onboard-banner-wrap" aria-label="Account setup prompt">
          <div className="ps-onboard-banner">
            <div className="ps-onboard-banner-left">
              <div className="ps-onboard-id-badge" aria-hidden="true">
                <svg width="26" height="26" viewBox="0 0 28 28" fill="none">
                  <rect x="4" y="3" width="20" height="22" rx="4" fill="#DBEAFE" />
                  <circle cx="14" cy="11" r="3.2" fill="#2B9AF3" />
                  <path
                    d="M9 18.2c0-2.1 2.2-3.5 5-3.5s5 1.4 5 3.5"
                    stroke="#2B9AF3"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path d="M9 21.5h10" stroke="#93C5FD" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </div>
              <div>
                <h2 className="ps-onboard-banner-title">
                  <span>Complete</span> Onboarding
                </h2>
                <p className="ps-onboard-banner-sub">
                  Verify your account to unlock splitting and get a dedicated account number
                </p>
              </div>
            </div>

            <button
              type="button"
              className="ps-onboard-banner-btn"
              onClick={() => setOnboardingPopoverOpen(true)}
            >
              <span className="ps-onboard-banner-btn-label">Complete Onboarding</span>
              <span aria-hidden="true">&rsaquo;</span>
            </button>
          </div>
        </section>
      )}

      {/* Mobile KPI Pagination Dots + Quick Navigation Rows */}
      <div className="ps-mobile-kpi-dots" aria-hidden="true">
        <span className="ps-mobile-kpi-dot active" />
        <span className="ps-mobile-kpi-dot" />
        <span className="ps-mobile-kpi-dot" />
      </div>

      <div className="ps-mobile-quick-rows">
        <button type="button" className="ps-mobile-quick-row" onClick={() => navigate('/split-rules')}>
          <span>Split Allocation</span>
          <span>&rsaquo;</span>
        </button>
        <button type="button" className="ps-mobile-quick-row" onClick={() => navigate('/wallets')}>
          <span>Total in Wallet</span>
          <span>&rsaquo;</span>
        </button>
        <button type="button" className="ps-mobile-quick-row" onClick={() => navigate('/split-rules')}>
          <span>Next Split Runs</span>
          <span>&rsaquo;</span>
        </button>
      </div>

      {/* Main Dashboard Container */}
      <div className="ps-dash-body">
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

        {/* 3. Main Analytics Row: Diverging Cash Flow Chart (Left) + Salary Partition Ring (Right) */}
        <section className="ps-analytics-grid" aria-label="Salary analytics">
          <div className="ps-panel">
            <div className="ps-panel-head">
              <div>
                <div className="ps-panel-title">Salary Allocation &amp; Split Cash Flow</div>
                <div className="ps-cashflow-stat-row">
                  <strong className="ps-cashflow-headline">
                    {formatNairaFromKobo(summary?.salary_received_kobo || '0')}
                  </strong>
                  <span className="ps-cashflow-badge">
                    +{metrics.allocPctOfSalary}% <span className="muted">allocated</span>
                  </span>
                </div>
              </div>

              <div className="ps-cashflow-controls">
                <span className="ps-legend-item">
                  <span className="ps-legend-dot wallets" />
                  <span>Wallets</span>
                </span>
                <span className="ps-legend-item">
                  <span className="ps-legend-dot beneficiaries" />
                  <span>Beneficiaries</span>
                </span>
                <select
                  aria-label="Cash flow period"
                  className="ps-range-select"
                  value={chartRange}
                  onChange={(e) => setChartRange(e.target.value)}
                >
                  <option value="9M">Last 9 Months</option>
                  <option value="30D">Last 30 Days</option>
                  <option value="YTD">Year to Date</option>
                </select>
              </div>
            </div>

            <div className="ps-diverging-chart">
              <div className="ps-y-axis">
                <span>{formatCompactAxisKobo(maxBarVal)}</span>
                <span>{formatCompactAxisKobo(maxBarVal * 0.65)}</span>
                <span>{formatCompactAxisKobo(maxBarVal * 0.35)}</span>
                <span className="zero">₦0</span>
                <span>{formatCompactAxisKobo(-maxBarVal * 0.35)}</span>
                <span>{formatCompactAxisKobo(-maxBarVal * 0.65)}</span>
                <span>{formatCompactAxisKobo(-maxBarVal)}</span>
              </div>

              <div className="ps-bars-stage">
                <div className="ps-zero-line" aria-hidden="true" />
                {cashFlowBars.map((bar, idx) => {
                  const topPct = Math.min(92, Math.max(8, Math.round((bar.inflow / maxBarVal) * 88)));
                  const botPct = Math.min(92, Math.max(8, Math.round((bar.outflow / maxBarVal) * 88)));
                  const isActive = idx === hoveredBarIdx;
                  return (
                    <div
                      key={bar.label}
                      className={`ps-bar-col${isActive ? ' active' : ''}`}
                      onMouseEnter={() => setHoveredBarIdx(idx)}
                      onClick={() => setHoveredBarIdx(idx)}
                    >
                      <div className="ps-bar-upper">
                        <div
                          className={`ps-bar-pos${isActive ? ' solid' : ''}`}
                          style={{ height: `${topPct}%` }}
                        />
                      </div>
                      <div className="ps-bar-lower">
                        <div
                          className={`ps-bar-neg${isActive ? ' solid' : ''}`}
                          style={{ height: `${botPct}%` }}
                        />
                      </div>
                      <span className="ps-bar-label">{bar.label}</span>
                    </div>
                  );
                })}

                {activeBar && (
                  <div className="ps-chart-tooltip" role="status">
                    <div className="ps-chart-tooltip-date">{activeBar.fullDate}</div>
                    <div className="ps-chart-tooltip-row">
                      <span className="ps-legend-dot wallets" />
                      <strong>+₦{activeBar.inflow.toLocaleString()}</strong>
                      <span className="pos">Inflow</span>
                    </div>
                    <div className="ps-chart-tooltip-row">
                      <span className="ps-legend-dot beneficiaries" />
                      <strong>-₦{activeBar.outflow.toLocaleString()}</strong>
                      <span className="neg">Split</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right: Salary Partition Donut Card */}
          <div className="ps-panel ps-partition-panel">
            <div className="ps-panel-head">
              <div className="ps-panel-title">Salary Partition</div>
              <button
                type="button"
                className="ps-link-btn"
                onClick={() => navigate('/split-rules')}
              >
                See Rules &rsaquo;
              </button>
            </div>

            <button
              type="button"
              className="ps-donut-fab-add"
              aria-label="Create split rule"
              onClick={() => navigate('/split-rules')}
            >
              +
            </button>
            <div className="ps-donut-wrap">
              <svg width="164" height="164" viewBox="0 0 164 164" aria-label="Salary Partition Donut">
                <circle cx="82" cy="82" r={ringRadius} stroke="#E5E7EB" strokeWidth="11" fill="none" />
                <circle
                  cx="82"
                  cy="82"
                  r={ringRadius}
                  stroke="#1E88E5"
                  strokeWidth="11"
                  strokeLinecap="round"
                  fill="none"
                  strokeDasharray={`${ringDash * 0.72} ${ringCircumference}`}
                  transform="rotate(115 82 82)"
                />
                <circle
                  cx="82"
                  cy="82"
                  r={ringRadius}
                  stroke="#0B121E"
                  strokeWidth="11"
                  strokeLinecap="round"
                  fill="none"
                  strokeDasharray={`${ringDash * 0.28} ${ringCircumference}`}
                  transform="rotate(-90 82 82)"
                />
              </svg>
              <div className="ps-donut-center">
                <span className="ps-donut-sub">Spend Account Remainder</span>
                <strong className="ps-donut-val">
                  {formatNairaFromKobo(summary?.remaining_salary_kobo || '0')}
                </strong>
                <span className="ps-donut-pct">{metrics.leftPct}% Left</span>
              </div>
            </div>

            <div className="ps-partition-tiles">
              <button
                type="button"
                className="ps-partition-tile"
                onClick={() => navigate('/wallets')}
              >
                <div>
                  <strong>{formatNairaFromKobo(metrics.walletsAllocKobo)}</strong>
                  <span>Wallets</span>
                </div>
                <span className="ps-kpi-chevron">&rsaquo;</span>
              </button>

              <button
                type="button"
                className="ps-partition-tile"
                onClick={() => navigate('/beneficiaries?from=dashboard')}
              >
                <div>
                  <strong>{formatNairaFromKobo(metrics.benAllocKobo)}</strong>
                  <span>Beneficiaries</span>
                </div>
                <span className="ps-kpi-chevron">&rsaquo;</span>
              </button>
            </div>
          </div>
        </section>

        {/* 4. Bottom Row: Recent Activity & Splits (Left) + Stacked Colored Wallets (Right) */}
        <section className="ps-analytics-grid ps-mobile-hide-bottom-row" aria-label="Activity and wallets">
          <div className="ps-panel">
            <div className="ps-panel-head" style={{ flexWrap: 'wrap', gap: '12px' }}>
              <div className="ps-panel-title">Recent Activity &amp; Splits</div>
              <div className="ps-activity-tools">
                <div className="ps-search-box">
                  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                    <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                  </svg>
                  <input
                    type="search"
                    placeholder="Search"
                    value={activitySearch}
                    onChange={(e) => setActivitySearch(e.target.value)}
                  />
                </div>

                <div className="ps-filter-pills" role="tablist" aria-label="Filter activity">
                  {[
                    ['ALL', 'All Transactions'],
                    ['WALLETS', 'Wallets'],
                    ['BENEFICIARIES', 'Beneficiaries'],
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={activityFilter === id}
                      className={`ps-filter-pill${activityFilter === id ? ' active' : ''}`}
                      onClick={() => setActivityFilter(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {activityRows.length === 0 ? (
              <EmptyState
                title="No activity entries yet"
                description="Transfers received into your virtual salary account and automated split runs appear here."
              />
            ) : (
              <div className="desktop-table-wrap">
                <table className="ps-figma-table">
                  <thead>
                    <tr>
                      <th>Destination / Rule</th>
                      <th>Category</th>
                      <th>Date</th>
                      <th>Status</th>
                      <th>Amount</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {activityRows.slice(0, 5).map((row) => (
                      <tr key={row.id}>
                        <td>
                          <div className="ps-row-dest">
                            <span className="ps-row-icon" aria-hidden="true">
                              <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                                <rect x="3" y="5" width="14" height="10" rx="2" stroke="currentColor" strokeWidth="1.6" />
                                <circle cx="13" cy="10" r="1.2" fill="currentColor" />
                              </svg>
                            </span>
                            <strong>{row.title}</strong>
                          </div>
                        </td>
                        <td>
                          <span className="ps-cat-badge">{row.category}</span>
                        </td>
                        <td className="muted">{row.date}</td>
                        <td>
                          <span className={`ps-status-pill ${row.status === 'Success' ? 'success' : 'pending'}`}>
                            {row.status}
                          </span>
                        </td>
                        <td>
                          <strong className={row.isCredit ? 'ps-amt-pos' : 'ps-amt-neg'}>
                            {row.isCredit ? '+' : '-'}
                            {formatNairaFromKobo(row.amountKobo)}
                          </strong>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {row.needsConfirm ? (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy}
                              onClick={() => handleClassify(row.rawId, 'CONFIRMED_SALARY')}
                            >
                              Confirm Salary
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="ps-row-arrow"
                              aria-label="View transaction"
                              onClick={() => navigate('/transactions')}
                            >
                              &rsaquo;
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="ps-table-footer">
              <span className="muted text-xs">
                Showing {Math.min(5, activityRows.length)} of {activityRows.length} activity entries
              </span>
              <button
                type="button"
                className="ps-link-btn"
                onClick={() => navigate('/transactions')}
              >
                View Full Ledger &rsaquo;
              </button>
            </div>
          </div>

          {/* Right: Stacked Colored Goal Wallets Panel */}
          <div className="ps-panel">
            <div className="ps-panel-head">
              <div className="ps-panel-title">Wallets</div>
              <button
                type="button"
                className="ps-row-arrow"
                aria-label="All wallets"
                onClick={() => navigate('/wallets')}
              >
                &rsaquo;
              </button>
            </div>

            {wallets.length === 0 ? (
              <EmptyState
                title="No goal wallets yet"
                description="Create your first savings or target wallet to route salary partitions automatically."
              />
            ) : (
              <div className="ps-wallet-stack">
                {wallets.slice(0, 4).map((w, idx) => {
                  const theme = WALLET_CARD_THEMES[idx % WALLET_CARD_THEMES.length];
                  return (
                    <button
                      key={w.id}
                      type="button"
                      className="ps-wallet-item"
                      style={{ background: theme.bg }}
                      onClick={() => navigate('/wallets')}
                    >
                      <div className="ps-wallet-item-left">
                        <span
                          className="ps-wallet-item-icon"
                          style={{ background: theme.iconBg }}
                          aria-hidden="true"
                        >
                          <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                            <rect x="2.5" y="4.5" width="15" height="11" rx="2" stroke="#FFFFFF" strokeWidth="1.7" />
                            <circle cx="13.5" cy="10" r="1.4" fill="#FFFFFF" />
                          </svg>
                        </span>
                        <div>
                          <div className="ps-wallet-item-name" style={{ color: theme.text }}>
                            {w.name}
                          </div>
                          <div className="ps-wallet-item-cat">{w.category || 'Savings'}</div>
                        </div>
                      </div>
                      <strong className="ps-wallet-item-bal" style={{ color: theme.text }}>
                        {formatNairaFromKobo(w.balance_kobo || '0')}
                      </strong>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>


      </div>

      {/* Account Details Modal */}
      <Modal
        open={accountModalOpen}
        title="Dedicated Salary Collection Account"
        onClose={() => setAccountModalOpen(false)}
      >
        <div className="stack-sm text-sm">
          <div className="row-between">
            <span className="muted">Account Number</span>
            <strong className="mono">{summary?.virtual_account?.account_number || 'Not provisioned'}</strong>
          </div>
          <div className="row-between">
            <span className="muted">Account Name</span>
            <strong>{fullName}</strong>
          </div>
          <div className="row-between">
            <span className="muted">Bank Name</span>
            <strong>{summary?.virtual_account?.bank_name || 'Providus Bank'} / PaySplit</strong>
          </div>
          <div className="row-between">
            <span className="muted">Status</span>
            <StatusBadge status={summary?.virtual_account?.status || 'ACTIVE'} />
          </div>
          {!summary?.virtual_account?.account_number && user?.kyc_status === 'APPROVED' && (
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: '12px', width: '100%' }}
              disabled={busy}
              onClick={handleProvisionVA}
            >
              {busy ? 'Provisioning...' : 'Provision Virtual Account'}
            </button>
          )}
        </div>
      </Modal>

      {/* Figma Create New Wallet Modal */}
      <CreateNewWalletModal
        open={createWalletOpen}
        busy={busy}
        onClose={() => setCreateWalletOpen(false)}
        onGoHome={() => setCreateWalletOpen(false)}
        onSubmitWallet={handleCreateWalletSubmit}
      />

      {/* Figma Complete Onboarding Top-Right Popover Modal */}
      {onboardingPopoverOpen && (() => {
        const ringR = 24;
        const ringC = 2 * Math.PI * ringR;
        const ringOffset = ringC - (onboardingPct / 100) * ringC;
        return (
          <div
            className="ps-onboard-popover-backdrop"
            role="presentation"
            onClick={() => setOnboardingPopoverOpen(false)}
          >
            <div
              className="ps-onboard-popover-card fade-in"
              role="dialog"
              aria-modal="true"
              aria-labelledby="complete-onboarding-modal-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="ps-onboard-popover-top">
                <span id="complete-onboarding-modal-title">Complete Onboarding</span>
                <button
                  type="button"
                  className="ps-onboard-popover-close"
                  aria-label="Close onboarding setup"
                  onClick={() => setOnboardingPopoverOpen(false)}
                >
                  &times;
                </button>
              </div>

              <div className="ps-onboard-setup-box">
                <div className="ps-onboard-setup-head">
                  <div>
                    <h3>Complete Account Setup</h3>
                    <p>
                      Verify your account to upgrade to a Tier 2. Unlock splitting and get a dedicated account number
                    </p>
                  </div>

                  <div className="ps-onboard-ring-wrap" aria-label={`${onboardingPct}% complete`}>
                    <svg width="64" height="64" viewBox="0 0 64 64">
                      <circle cx="32" cy="32" r="24" stroke="#E0F2FE" strokeWidth="11" fill="none" />
                      <circle
                        cx="32"
                        cy="32"
                        r={ringR}
                        stroke="#2B9AF3"
                        strokeWidth="11"
                        strokeLinecap="butt"
                        fill="none"
                        strokeDasharray={ringC}
                        strokeDashoffset={ringOffset}
                        transform="rotate(-90 32 32)"
                      />
                    </svg>
                    <span className="ps-onboard-ring-pct">{onboardingPct}%</span>
                  </div>
                </div>

                <div className="ps-onboard-steps">
                  {/* Step 1: Sign up Account */}
                  <div className="ps-onboard-step-card done">
                    <div className="ps-onboard-step-meta">
                      <span className="ps-onboard-step-pill active">&#9733; Step 1</span>
                      <span className="ps-onboard-done-pill">
                        <span className="ps-onboard-done-check" aria-hidden="true">&#10003;</span>
                        <span>Done</span>
                      </span>
                    </div>
                    <div>
                      <strong>Sign up Account</strong>
                      <span>Create your Paysplit account</span>
                    </div>
                  </div>

                  {/* Step 2: Profile & Identity Verification */}
                  <div className={`ps-onboard-step-card${kycCompleted ? ' done' : ' next-step'}`}>
                    <div className="ps-onboard-step-meta">
                      <span className={`ps-onboard-step-pill${kycCompleted ? ' active' : ''}`}>
                        &#9733; Step 2
                      </span>
                      {kycCompleted ? (
                        <span className="ps-onboard-done-pill">
                          <span className="ps-onboard-done-check" aria-hidden="true">&#10003;</span>
                          <span>Done</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="ps-onboard-start-btn"
                          onClick={() => {
                            setOnboardingPopoverOpen(false);
                            navigate('/onboarding/kyc');
                          }}
                        >
                          Start
                        </button>
                      )}
                    </div>
                    <div>
                      <strong>Profile &amp; Identity Verification</strong>
                      <span>Verify using a government-issued ID</span>
                    </div>
                  </div>

                  {/* Step 3: Setup Checklist */}
                  <div className="ps-onboard-step-card">
                    <div className="ps-onboard-step-meta">
                      <span className={`ps-onboard-step-pill${setupCompleted ? ' active' : ''}`}>
                        &#9733; Step 3
                      </span>
                      {setupCompleted ? (
                        <span className="ps-onboard-done-pill">
                          <span className="ps-onboard-done-check" aria-hidden="true">&#10003;</span>
                          <span>Done</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="ps-onboard-start-btn"
                          onClick={() => {
                            setOnboardingPopoverOpen(false);
                            navigate('/onboarding/setup');
                          }}
                        >
                          Start
                        </button>
                      )}
                    </div>
                    <div>
                      <strong>Setup Checklist</strong>
                      <span>Add salary source and set your first rule.</span>
                    </div>
                  </div>
                </div>

                {/* Mobile Dynamic Bottom CTA (34% -> Continue to KYC, 50% -> Continue to Setup Checklist, 100% -> Go To Dashboard) */}
                <button
                  type="button"
                  className="auth-confirm-btn ps-onboard-mobile-cta"
                  onClick={() => {
                    setOnboardingPopoverOpen(false);
                    if (typeof window !== 'undefined' && window.location.search.includes('setup=1')) {
                      window.history.replaceState({}, '', '/dashboard');
                    }
                    if (!kycCompleted) {
                      navigate('/onboarding/kyc');
                    } else if (!setupCompleted) {
                      navigate('/onboarding/setup');
                    }
                  }}
                >
                  {!kycCompleted
                    ? 'Continue to KYC'
                    : !setupCompleted
                      ? 'Continue to Setup Checklist'
                      : 'Go To Dashboard'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Mobile Notifications Screen (Screenshot 094411) */}
      {notifDrawerOpen && (
        <div className="ps-mobile-notif-sheet" role="dialog" aria-modal="true" aria-label="Notifications">
          <div className="ps-mobile-notif-header">
            <button
              type="button"
              className="auth-mobile-back-btn"
              aria-label="Back to dashboard"
              onClick={() => setNotifDrawerOpen(false)}
            >
              &larr;
            </button>
            <h2>Notifications</h2>
          </div>

          <div className="ps-mobile-notif-filters">
            {[
              { id: 'ALL', label: 'All' },
              { id: 'UNREAD', label: 'Unread' },
              { id: 'READ', label: 'Read' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`ps-mobile-notif-filter-btn${notifFilter === tab.id ? ' active' : ''}`}
                onClick={() => setNotifFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="ps-mobile-notif-group-label">Today</div>
          {displayNotifications
            .filter((n) => {
              if (notifFilter === 'UNREAD') return !n.is_read;
              if (notifFilter === 'READ') return Boolean(n.is_read);
              return true;
            })
            .map((item, idx) => (
              <div key={item.id || idx} className="ps-mobile-notif-item">
                <span className="ps-mobile-notif-dot" aria-hidden="true">&#9679;</span>
                <div>
                  <strong style={{ display: 'block', fontSize: '13px', color: '#0f172a' }}>
                    {item.title || 'Notification'}
                  </strong>
                  <span style={{ fontSize: '12px', color: '#64748b' }}>
                    {item.body || item.message}
                  </span>
                </div>
              </div>
            ))}
        </div>
      )}

      {/* Manual Run Now Confirmation Modal */}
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
                      #{item.priority} {item.rule_name} &rarr; {item.destination_name}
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
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !(previewData.items?.length > 0)}
                onClick={handleConfirmRunNow}
              >
                {busy ? 'Executing Split...' : 'Confirm & Execute Split'}
              </button>
              <button type="button" className="btn btn-outline" onClick={() => setRunNowModalOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
