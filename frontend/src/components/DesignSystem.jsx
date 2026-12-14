import { useEffect, useState } from 'react';
import { ApiAlert, StatusBadge } from './States';
import { beneficiariesService } from '../services/beneficiariesService';
import { rulesService } from '../services/rulesService';
import { walletsService } from '../services/walletsService';
import {
  formatNairaFromKobo,
  nairaInputToKoboString,
  parseKobo,
  percentInputToBps,
} from '../utils/kobo';

export function PaySplitMark({ size = 28, onDark = false, variant = 'dark' }) {
  const isBlue = variant === 'blue';
  const bodyFill = isBlue ? '#2B9AF3' : onDark ? '#FFFFFF' : '#0B0F19';
  const cutStroke = isBlue ? '#FFFFFF' : onDark ? '#0B0F19' : '#FFFFFF';
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
      {/* Protruding diagonal split bar tips at bottom-left and top-right */}
      <path d="M5.5 30.5 30.5 5.5" stroke={bodyFill} strokeWidth="3.2" strokeLinecap="round" />
      {/* Solid octagon body */}
      <path
        d="M12.6 4.5h10.8L31.5 12.6v10.8L23.4 31.5H12.6L4.5 23.4V12.6L12.6 4.5Z"
        fill={bodyFill}
      />
      {/* Crisp white interior diagonal split line */}
      <path d="M8.8 27.2 27.2 8.8" stroke={cutStroke} strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export function PaySplitLogo({ onDark = false }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.55rem',
        fontWeight: 700,
        fontSize: '1.125rem',
        letterSpacing: '-0.02em',
        color: onDark ? '#FFFFFF' : '#0B0F19',
      }}
    >
      <PaySplitMark size={28} onDark={onDark} variant="blue" />
      <span>Paysplit</span>
    </span>
  );
}

export function ArrowRightIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3 8h10m0 0-3.5-3.5M13 8l-3.5 3.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function UiButton({
  variant = 'primary',
  size = 'md',
  withArrow = false,
  className = '',
  children,
  ...rest
}) {
  const variantCls = {
    primary: 'btn-primary',
    inactive: 'btn-inactive',
    outline: 'btn-outline',
    textlink: 'btn-textlink',
    danger: 'btn-danger',
  }[variant] || 'btn-primary';

  const sizeCls = size === 'lg' ? 'btn-lg' : size === 'sm' ? 'btn-sm' : '';

  return (
    <button type="button" className={`btn ${variantCls} ${sizeCls} ${className}`.trim()} {...rest}>
      <span>{children}</span>
      {withArrow && <ArrowRightIcon />}
    </button>
  );
}

export function PrioritySlider({ id = 'priority-slider', value = 1, onChange, min = 1, max = 10 }) {
  const numVal = Math.min(max, Math.max(min, Number(value) || 1));
  const fillPercent = Math.round(((numVal - min) / (max - min)) * 100);

  return (
    <div className="priority-slider-wrap">
      <div className="row-between">
        <label htmlFor={id} style={{ marginBottom: 0 }}>
          Execution Priority
        </label>
        <span className="priority-thumb-badge">Priority #{numVal}</span>
      </div>
      <div className="priority-slider-track-box">
        <div className="priority-striped-bar" aria-hidden="true">
          <div className="priority-striped-fill" style={{ width: `${Math.max(10, fillPercent)}%` }} />
        </div>
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          value={numVal}
          onChange={(e) => onChange(Number(e.target.value))}
          className="priority-range-input"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={numVal}
        />
      </div>
      <div className="row-between text-xs muted">
        <span>Highest (1)</span>
        <span>Lowest (10)</span>
      </div>
    </div>
  );
}

export function SalaryProgressRing({ salaryReceivedKobo = '0', totalAllocatedKobo = '0', remainingKobo = '0' }) {
  const received = parseKobo(salaryReceivedKobo);
  const allocated = parseKobo(totalAllocatedKobo);
  const pct = received > 0n ? Math.min(100, Number((allocated * 100n) / received)) : 0;

  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (pct / 100) * circumference;

  return (
    <div className="card row-between" style={{ alignItems: 'center' }}>
      <div style={{ position: 'relative', width: 132, height: 132, flexShrink: 0 }}>
        <svg width="132" height="132" viewBox="0 0 132 132" aria-label={`Salary partition progress ${pct}%`}>
          <circle cx="66" cy="66" r={radius} stroke="#EBEBEB" strokeWidth="12" fill="none" />
          <circle
            cx="66"
            cy="66"
            r={radius}
            stroke="#33A7F5"
            strokeWidth="12"
            strokeLinecap="round"
            fill="none"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            transform="rotate(-90 66 66)"
          />
        </svg>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <strong style={{ fontSize: '1.25rem', color: 'var(--blue-850)' }}>{pct}%</strong>
          <span className="text-xs muted">Allocated</span>
        </div>
      </div>

      <div className="stack-xs" style={{ flex: 1, minWidth: 160 }}>
        <h3>Salary Partition Ring</h3>
        <div className="row-between text-sm">
          <span className="muted">Allocated</span>
          <strong className="mono">{formatNairaFromKobo(totalAllocatedKobo)}</strong>
        </div>
        <div className="row-between text-sm">
          <span className="muted">Unallocated clearing</span>
          <strong className="mono">{formatNairaFromKobo(remainingKobo)}</strong>
        </div>
      </div>
    </div>
  );
}

export function NotificationDeck({ items = [], onView }) {
  if (!items || items.length === 0) {
    return (
      <div className="notif-deck">
        <div className="notif-deck-card">
          <div>
            <strong style={{ fontSize: '0.9rem' }}>All caught up</strong>
            <div style={{ fontSize: '0.78rem', color: 'var(--blue-200)' }}>
              Payday arrivals, rule runs, and payout alerts appear here.
            </div>
          </div>
          <button type="button" className="notif-deck-view-btn" onClick={onView}>
            View &rsaquo;
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="notif-deck">
      {items.slice(0, 3).map((item) => (
        <div key={item.id} className="notif-deck-card">
          <div style={{ minWidth: 0 }}>
            <strong style={{ fontSize: '0.88rem', display: 'block' }}>{item.title}</strong>
            <div style={{ fontSize: '0.76rem', color: 'var(--blue-200)' }}>{item.body}</div>
          </div>
          <button type="button" className="notif-deck-view-btn" onClick={() => onView(item)}>
            View &rsaquo;
          </button>
        </div>
      ))}
    </div>
  );
}

function formatOrdinalDay(dayNum) {
  const n = Number(dayNum);
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

function StepperGlyph({ id }) {
  if (id === 'income') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="7" width="20" height="14" rx="2" />
        <path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2" />
      </svg>
    );
  }
  if (id === 'wallets') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="11" width="18" height="11" rx="2" />
        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
      </svg>
    );
  }
  if (id === 'recipients') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M8 9h8M8 13h5M8 17h3" />
      </svg>
    );
  }
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="5" r="2.5" />
      <circle cx="6.5" cy="17.5" r="2.5" />
      <circle cx="17.5" cy="17.5" r="2.5" />
      <path d="M10.4 7.1 7.6 15.2M13.6 7.1l2.8 8.1M9 17.5h6" />
    </svg>
  );
}

const WALLET_ACCENT_OPTIONS = [
  { id: 'green', label: 'Green', hex: '#22C55E' },
  { id: 'blue', label: 'Blue', hex: '#33A7F5' },
  { id: 'orange', label: 'Orange', hex: '#FF9538' },
  { id: 'navy', label: 'Navy', hex: '#0F324A' },
  { id: 'red', label: 'Coral Red', hex: '#FF383C' },
];

const WALLET_CATEGORY_OPTIONS = [
  'Emergency',
  'Education',
  'Rent & Housing',
  'Savings',
  'Investments',
  'Travel',
  'Family & Support',
];

export function SetupChecklistWizard({
  user,
  summary,
  walletsCount = 0,
  beneficiariesCount = 0,
  rulesCount = 0,
  busy = false,
  onProvisionVA,
  onSaveSalaryDay,
  onRefreshDashboard,
  navigate,
  isModal = false,
  onClose,
}) {
  const [activeStep, setActiveStep] = useState(0);
  const [salaryDayInput, setSalaryDayInput] = useState(String(user?.expected_salary_day || 28));
  const [copied, setCopied] = useState(false);
  const [submittingStep, setSubmittingStep] = useState(false);
  const [stepError, setStepError] = useState(null);

  // Step 2: Inline Create First Wallet state
  const [walletName, setWalletName] = useState('');
  const [walletCategory, setWalletCategory] = useState('Emergency');
  const [walletTarget, setWalletTarget] = useState('');
  const [noTargetAmount, setNoTargetAmount] = useState(false);
  const [walletColor, setWalletColor] = useState('green');

  // Step 3: Inline Create First Recipient/Beneficiary state
  const [banks, setBanks] = useState([]);
  const [recipientBankCode, setRecipientBankCode] = useState('');
  const [recipientAccountNumber, setRecipientAccountNumber] = useState('');
  const [recipientCategory, setRecipientCategory] = useState('Emergency');
  const [recipientNarration, setRecipientNarration] = useState('');
  const [recipientResolvedName, setRecipientResolvedName] = useState('');
  const [recipientResolvedBankName, setRecipientResolvedBankName] = useState('');
  const [resolvingRecipient, setResolvingRecipient] = useState(false);
  const [recipientResolveError, setRecipientResolveError] = useState('');

  // Step 4: Inline Create First Split Rule state
  const [walletsList, setWalletsList] = useState([]);
  const [beneficiariesList, setBeneficiariesList] = useState([]);
  const [ruleName, setRuleName] = useState('');
  const [rulePriority, setRulePriority] = useState(Math.min(10, (rulesCount || 0) + 1));
  const [ruleTargetType, setRuleTargetType] = useState('WALLET');
  const [ruleDestinationId, setRuleDestinationId] = useState('');
  const [ruleAllocationType, setRuleAllocationType] = useState('FIXED');
  const [ruleValue, setRuleValue] = useState('');

  const refreshSetupOptions = async () => {
    try {
      const [bRes, wRes, benRes] = await Promise.allSettled([
        beneficiariesService.listBanks(),
        walletsService.list(),
        beneficiariesService.list(),
      ]);
      if (bRes.status === 'fulfilled') setBanks(bRes.value?.items || []);
      if (wRes.status === 'fulfilled') setWalletsList(wRes.value?.items || []);
      if (benRes.status === 'fulfilled') setBeneficiariesList(benRes.value?.items || []);
    } catch {
      // Ignore pre-KYC or transient load errors; step forms handle empty states cleanly
    }
  };

  useEffect(() => {
    refreshSetupOptions();
  }, []);

  useEffect(() => {
    const cleanAcct = recipientAccountNumber.trim();
    if (!recipientBankCode || !/^\d{10}$/.test(cleanAcct)) {
      setRecipientResolvedName('');
      setRecipientResolvedBankName('');
      setRecipientResolveError('');
      setResolvingRecipient(false);
      return undefined;
    }

    let cancelled = false;
    setResolvingRecipient(true);
    setRecipientResolveError('');
    beneficiariesService
      .resolveAccount({ bank_code: recipientBankCode, account_number: cleanAcct })
      .then((res) => {
        if (cancelled) return;
        setRecipientResolvedName(res?.account_name || '');
        setRecipientResolvedBankName(res?.bank_name || '');
      })
      .catch((err) => {
        if (cancelled) return;
        setRecipientResolvedName('');
        setRecipientResolvedBankName('');
        setRecipientResolveError(err?.message || 'Unable to verify account number.');
      })
      .finally(() => {
        if (!cancelled) setResolvingRecipient(false);
      });

    return () => {
      cancelled = true;
    };
  }, [recipientBankCode, recipientAccountNumber]);

  useEffect(() => {
    const pool = ruleTargetType === 'WALLET' ? walletsList : beneficiariesList;
    if (pool.length === 0) {
      setRuleDestinationId('');
    } else if (!pool.some((item) => item.id === ruleDestinationId)) {
      setRuleDestinationId(pool[0].id);
    }
  }, [ruleTargetType, walletsList, beneficiariesList, ruleDestinationId]);

  const incomeDone = Boolean(summary?.virtual_account);
  const walletsDone = walletsCount > 0;
  const recipientsDone = beneficiariesCount > 0;
  const rulesDone = rulesCount > 0;

  const steps = [
    { id: 'income', label: 'Income', caption: 'Salary Info', done: incomeDone },
    { id: 'wallets', label: 'Wallets', caption: 'Savings Vault', done: walletsDone },
    { id: 'recipients', label: 'Recipients', caption: 'Beneficiary', done: recipientsDone },
    { id: 'rules', label: 'Rules', caption: 'Split Strategy', done: rulesDone },
  ];

  const handleCopy = () => {
    if (!summary?.virtual_account?.account_number) return;
    navigator.clipboard?.writeText(summary.virtual_account.account_number);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleNext = async () => {
    setStepError(null);
    if (activeStep === 0 && onSaveSalaryDay) {
      const nextDay = Number(salaryDayInput);
      if (Number.isInteger(nextDay) && nextDay >= 1 && nextDay <= 31 && nextDay !== Number(user?.expected_salary_day)) {
        await onSaveSalaryDay(nextDay);
      }
    }

    if (activeStep === 1 && walletName.trim()) {
      let targetKobo = null;
      if (!noTargetAmount && walletTarget.trim()) {
        try {
          targetKobo = nairaInputToKoboString(walletTarget.replace(/[₦\s]/g, ''));
          if (BigInt(targetKobo) <= 0n) {
            setStepError({ message: 'Target amount must be greater than ₦0 or check "No Targeted Amount".' });
            return;
          }
        } catch (err) {
          setStepError({ message: err.message });
          return;
        }
      }
      setSubmittingStep(true);
      try {
        const created = await walletsService.create({
          name: walletName.trim(),
          category: walletCategory || null,
          target_amount_kobo: targetKobo,
        });
        try {
          const existingColors = JSON.parse(localStorage.getItem('paysplit_wallet_colors') || '{}');
          existingColors[created.id] = walletColor;
          localStorage.setItem('paysplit_wallet_colors', JSON.stringify(existingColors));
        } catch {
          // ignore storage quota errors
        }
        setWalletName('');
        setWalletTarget('');
        setNoTargetAmount(false);
        await refreshSetupOptions();
        if (onRefreshDashboard) await onRefreshDashboard();
      } catch (err) {
        setStepError(err);
        setSubmittingStep(false);
        return;
      } finally {
        setSubmittingStep(false);
      }
    }

    if (activeStep === 2 && (recipientBankCode || recipientAccountNumber.trim())) {
      const cleanAcct = recipientAccountNumber.trim();
      if (!recipientBankCode) {
        setStepError({ message: 'Please select a bank for this recipient.' });
        return;
      }
      if (!/^\d{10}$/.test(cleanAcct)) {
        setStepError({ message: 'Recipient account number must be 10 numeric digits.' });
        return;
      }
      if (resolvingRecipient) {
        setStepError({ message: 'Please wait for account name verification to complete.' });
        return;
      }
      const selectedBank = banks.find((b) => b.code === recipientBankCode);
      const bankName = recipientResolvedBankName || selectedBank?.name || recipientBankCode;
      let accountName = recipientResolvedName;
      if (!accountName) {
        setSubmittingStep(true);
        try {
          const res = await beneficiariesService.resolveAccount({
            bank_code: recipientBankCode,
            account_number: cleanAcct,
          });
          accountName = res?.account_name || '';
        } catch (err) {
          setStepError(err);
          setSubmittingStep(false);
          return;
        }
      }
      if (!accountName) {
        setStepError({ message: recipientResolveError || 'Could not verify the recipient account name.' });
        setSubmittingStep(false);
        return;
      }
      setSubmittingStep(true);
      try {
        const createdBen = await beneficiariesService.create({
          name: accountName,
          category: recipientCategory || undefined,
          bank_code: recipientBankCode,
          bank_name: bankName,
          account_number: cleanAcct,
          account_name: accountName,
          default_narration: recipientNarration.trim() || undefined,
        });
        setRecipientBankCode('');
        setRecipientAccountNumber('');
        setRecipientNarration('');
        setRecipientResolvedName('');
        setRecipientResolvedBankName('');
        if (walletsList.length === 0 && createdBen?.id) {
          setRuleTargetType('BENEFICIARY');
          setRuleDestinationId(createdBen.id);
        }
        await refreshSetupOptions();
        if (onRefreshDashboard) await onRefreshDashboard();
      } catch (err) {
        setStepError(err);
        setSubmittingStep(false);
        return;
      } finally {
        setSubmittingStep(false);
      }
    }

    if (activeStep === 3 && (ruleName.trim() || ruleValue.trim())) {
      if (!ruleName.trim()) {
        setStepError({ message: 'Please enter a Rule Name.' });
        return;
      }
      if (!ruleDestinationId) {
        setStepError({
          message:
            ruleTargetType === 'WALLET'
              ? 'Please create or select a target Wallet first.'
              : 'Please create or select a target Beneficiary first.',
        });
        return;
      }
      const payload = {
        name: ruleName.trim(),
        target_type: ruleTargetType,
        destination_id: ruleDestinationId,
        allocation_type: ruleAllocationType === 'FIXED' ? 'FIXED_AMOUNT' : ruleAllocationType,
        priority: Number(rulePriority) || 1,
      };
      try {
        if (ruleAllocationType === 'FIXED') {
          payload.fixed_amount_kobo = nairaInputToKoboString(ruleValue.replace(/[₦,\s]/g, ''));
          if (BigInt(payload.fixed_amount_kobo) <= 0n) {
            setStepError({ message: 'Fixed allocation amount must be greater than ₦0.' });
            return;
          }
        } else {
          payload.percentage_bps = percentInputToBps(ruleValue.replace(/[%\s]/g, ''));
        }
      } catch (err) {
        setStepError({ message: err.message });
        return;
      }

      setSubmittingStep(true);
      try {
        await rulesService.create(payload);
        setRuleName('');
        setRuleValue('');
        await refreshSetupOptions();
        if (onRefreshDashboard) await onRefreshDashboard();
      } catch (err) {
        setStepError(err);
        setSubmittingStep(false);
        return;
      } finally {
        setSubmittingStep(false);
      }
    }

    if (activeStep < 3) {
      setActiveStep((prev) => prev + 1);
    } else if (isModal && onClose) {
      onClose();
    } else {
      navigate('/split-rules');
    }
  };

  const handleSecondaryAction = () => {
    setStepError(null);
    if (activeStep > 0) {
      setActiveStep((prev) => prev - 1);
    } else if (isModal && onClose) {
      onClose();
    } else {
      setActiveStep(1);
    }
  };

  const activeColorHex = WALLET_ACCENT_OPTIONS.find((c) => c.id === walletColor)?.hex || '#22C55E';
  const trackPct = activeStep === 0 ? 0 : activeStep === 1 ? 42 : activeStep === 2 ? 71 : 100;

  const wizardContent = (
    <section
      className={isModal ? 'setup-modal-card fade-in' : 'card setup-inline-card'}
      role={isModal ? 'dialog' : undefined}
      aria-modal={isModal ? 'true' : undefined}
      aria-label="Configure your Salary Partitions"
    >
      <div className="setup-wizard-hero">
        <div className="setup-wizard-heading">
          <h2>Configure your Salary Partitions</h2>
          <p>Complete 4 steps to activate automated salary partitions.</p>
        </div>

        <div className="setup-figma-stepper" role="tablist" aria-label="Setup steps">
          <div className="setup-stepper-track" aria-hidden="true">
            <div className="setup-stepper-track-fill" style={{ width: `${trackPct}%` }}>
              {activeStep > 0 && activeStep < 3 && <span className="setup-stepper-progress-dot" />}
            </div>
          </div>
          {steps.map((s, idx) => {
            const isActive = activeStep === idx;
            const isCompleted = idx < activeStep || s.done;
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`setup-figma-step-btn${isActive ? ' active' : ''}${isCompleted && !isActive ? ' done' : ''}`}
                onClick={() => {
                  setStepError(null);
                  setActiveStep(idx);
                }}
              >
                <span className="setup-figma-icon-box">
                  <StepperGlyph id={s.id} />
                </span>
                <span className="setup-figma-step-title">{s.label}</span>
                <span className="setup-figma-step-sub">{s.caption}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="setup-body-panel">
        <ApiAlert error={stepError} />
        {activeStep === 0 && (
          <div className="setup-step-content">
            <h3 className="setup-section-title">Salary Income Source</h3>

            {/* CRITICAL PRD §6.2 BOUNDARY: Dedicated Virtual Collection Account (FR-07) + Expected Payday Day (FR-08) ONLY. Never render card or external bank linking inputs. */}
            <div className="kyc-field">
              <label>Dedicated Salary Collection Account</label>
              {summary?.virtual_account ? (
                <div className="setup-va-box">
                  <div>
                    <div className="setup-va-number mono">{summary.virtual_account.account_number}</div>
                    <div className="setup-va-meta">
                      <span>{summary.virtual_account.bank_name}</span>
                      <StatusBadge status={summary.virtual_account.status} />
                    </div>
                  </div>
                  <UiButton variant="outline" size="sm" onClick={handleCopy}>
                    {copied ? 'Copied' : 'Copy'}
                  </UiButton>
                </div>
              ) : (
                <div className="setup-va-box">
                  <div className="text-sm muted">
                    {user?.kyc_status === 'APPROVED'
                      ? 'Your KYC is approved. Provision your dedicated Naira virtual salary account.'
                      : 'Complete Identity Verification (KYC) first to unlock your virtual salary account.'}
                  </div>
                  {user?.kyc_status === 'APPROVED' ? (
                    <UiButton variant="primary" size="sm" disabled={busy} onClick={onProvisionVA}>
                      Provision Account
                    </UiButton>
                  ) : (
                    <UiButton variant="primary" size="sm" onClick={() => navigate('/onboarding/kyc')}>
                      Complete KYC
                    </UiButton>
                  )}
                </div>
              )}
            </div>

            <div className="kyc-field">
              <label htmlFor="setup-salary-day">Expected Payday Day of Month</label>
              <select
                id="setup-salary-day"
                value={salaryDayInput}
                onChange={(e) => setSalaryDayInput(e.target.value)}
              >
                {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                  <option key={day} value={String(day)}>
                    {formatOrdinalDay(day)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {activeStep === 1 && (
          <div className="setup-step-content">
            <div className="row-between">
              <h3 className="setup-section-title">Create First Wallet</h3>
              {walletsDone && (
                <button
                  type="button"
                  className="auth-inline-blue-link"
                  onClick={() => navigate('/wallets')}
                >
                  {walletsCount} active &bull; Manage
                </button>
              )}
            </div>

            <div className="setup-wallet-grid">
              <div className="kyc-field">
                <label htmlFor="setup-wallet-name">Wallet Name *</label>
                <input
                  id="setup-wallet-name"
                  value={walletName}
                  onChange={(e) => setWalletName(e.target.value)}
                  placeholder="e.g Children school fees"
                />
              </div>

              <div className="kyc-field">
                <label htmlFor="setup-wallet-category">Select Category</label>
                <select
                  id="setup-wallet-category"
                  value={walletCategory}
                  onChange={(e) => setWalletCategory(e.target.value)}
                >
                  {WALLET_CATEGORY_OPTIONS.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div className="kyc-field">
                <label htmlFor="setup-wallet-target">Budget Target Amount (₦)</label>
                <input
                  id="setup-wallet-target"
                  type="text"
                  inputMode="decimal"
                  disabled={noTargetAmount}
                  value={noTargetAmount ? '' : walletTarget}
                  onChange={(e) => setWalletTarget(e.target.value)}
                  placeholder="e.g ₦1,500,000"
                />
                <label className="setup-checkbox-row" htmlFor="setup-wallet-no-target">
                  <input
                    id="setup-wallet-no-target"
                    type="checkbox"
                    checked={noTargetAmount}
                    onChange={(e) => setNoTargetAmount(e.target.checked)}
                  />
                  <span>No Targeted Amount</span>
                </label>
              </div>

              <div className="kyc-field">
                <label htmlFor="setup-wallet-color">Accent Color</label>
                <div className="setup-color-select-wrap">
                  <span
                    className="setup-color-swatch"
                    style={{ backgroundColor: activeColorHex }}
                    aria-hidden="true"
                  />
                  <select
                    id="setup-wallet-color"
                    value={walletColor}
                    onChange={(e) => setWalletColor(e.target.value)}
                  >
                    {WALLET_ACCENT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeStep === 2 && (
          <div className="setup-step-content">
            <div className="row-between">
              <h3 className="setup-section-title">Create First Recipient/Beneficiary</h3>
              {recipientsDone && (
                <button
                  type="button"
                  className="auth-inline-blue-link"
                  onClick={() => navigate('/beneficiaries')}
                >
                  {beneficiariesCount} saved &bull; Manage
                </button>
              )}
            </div>

            <div className="setup-form-card">
              <div className="kyc-field">
                <label htmlFor="setup-ben-bank">Bank Name *</label>
                <select
                  id="setup-ben-bank"
                  value={recipientBankCode}
                  onChange={(e) => setRecipientBankCode(e.target.value)}
                >
                  <option value="">e.g Access bank</option>
                  {banks.map((b) => (
                    <option key={b.code} value={b.code}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="setup-wallet-grid">
                <div className="kyc-field">
                  <label htmlFor="setup-ben-acct">Account Number (10 Digits)</label>
                  <input
                    id="setup-ben-acct"
                    type="text"
                    inputMode="numeric"
                    maxLength={10}
                    value={recipientAccountNumber}
                    onChange={(e) => setRecipientAccountNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="e.g 1234567898"
                  />
                  {resolvingRecipient && (
                    <div className="setup-resolved-pending">Resolving account name...</div>
                  )}
                  {!resolvingRecipient && recipientResolvedName && (
                    <div className="setup-resolved-name" aria-live="polite">
                      <span>{recipientResolvedName}</span>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M12 2a10 10 0 1 0 10 10A10.011 10.011 0 0 0 12 2Zm-1.25 14.2-3.5-3.5 1.4-1.4 2.1 2.1 4.6-4.6 1.4 1.4Z" />
                      </svg>
                    </div>
                  )}
                  {!resolvingRecipient && recipientResolveError && (
                    <div className="text-xs" style={{ color: 'var(--accent-red)', marginTop: '0.35rem' }}>
                      {recipientResolveError}
                    </div>
                  )}
                </div>

                <div className="kyc-field">
                  <label htmlFor="setup-ben-cat">Select Category</label>
                  <select
                    id="setup-ben-cat"
                    value={recipientCategory}
                    onChange={(e) => setRecipientCategory(e.target.value)}
                  >
                    {WALLET_CATEGORY_OPTIONS.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="kyc-field">
                <label htmlFor="setup-ben-narration">Payment Narration / Reference Note (optional)</label>
                <input
                  id="setup-ben-narration"
                  value={recipientNarration}
                  onChange={(e) => setRecipientNarration(e.target.value)}
                  placeholder="e.g., payment for rent"
                />
              </div>
            </div>
          </div>
        )}

        {activeStep === 3 && (
          <div className="setup-step-content">
            <div className="row-between">
              <h3 className="setup-section-title">Create First Split Rule</h3>
              {rulesDone && (
                <button
                  type="button"
                  className="auth-inline-blue-link"
                  onClick={() => navigate('/split-rules')}
                >
                  {rulesCount} active &bull; Manage
                </button>
              )}
            </div>

            <div className="setup-wallet-grid">
              <div className="kyc-field">
                <label htmlFor="setup-rule-name">Rule Name *</label>
                <input
                  id="setup-rule-name"
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="e.g Payment for gbese"
                />
              </div>

              <div className="kyc-field">
                <label htmlFor="setup-rule-priority">Priority</label>
                <select
                  id="setup-rule-priority"
                  value={rulePriority}
                  onChange={(e) => setRulePriority(Number(e.target.value))}
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="kyc-field">
              <label>Destination Type *</label>
              <div className="setup-dest-type-grid" role="radiogroup" aria-label="Destination Type">
                <button
                  type="button"
                  role="radio"
                  aria-checked={ruleTargetType === 'WALLET'}
                  className={`setup-dest-card${ruleTargetType === 'WALLET' ? ' active' : ''}`}
                  onClick={() => setRuleTargetType('WALLET')}
                >
                  <span className="setup-dest-card-left">
                    <span className="setup-dest-icon">
                      <StepperGlyph id="wallets" />
                    </span>
                    <span>
                      <span className="setup-dest-title" style={{ display: 'block' }}>Move to Wallet</span>
                      <span className="setup-dest-sub" style={{ display: 'block' }}>Internal budget, savings acc..</span>
                    </span>
                  </span>
                  <span className="setup-dest-radio" aria-hidden="true">
                    {ruleTargetType === 'WALLET' && <span className="setup-dest-radio-dot" />}
                  </span>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={ruleTargetType === 'BENEFICIARY'}
                  className={`setup-dest-card${ruleTargetType === 'BENEFICIARY' ? ' active' : ''}`}
                  onClick={() => setRuleTargetType('BENEFICIARY')}
                >
                  <span className="setup-dest-card-left">
                    <span className="setup-dest-icon">
                      <StepperGlyph id="recipients" />
                    </span>
                    <span>
                      <span className="setup-dest-title" style={{ display: 'block' }}>Send to Beneficiary</span>
                      <span className="setup-dest-sub" style={{ display: 'block' }}>External bank payout</span>
                    </span>
                  </span>
                  <span className="setup-dest-radio" aria-hidden="true">
                    {ruleTargetType === 'BENEFICIARY' && <span className="setup-dest-radio-dot" />}
                  </span>
                </button>
              </div>
            </div>

            <div className="kyc-field">
              <label htmlFor="setup-rule-dest">
                {ruleTargetType === 'WALLET' ? 'Select Wallet *' : 'Select Beneficiary *'}
              </label>
              <select
                id="setup-rule-dest"
                value={ruleDestinationId}
                onChange={(e) => setRuleDestinationId(e.target.value)}
              >
                {ruleTargetType === 'WALLET' ? (
                  walletsList.length === 0 ? (
                    <option value="">No wallets yet — go back to Wallets or skip</option>
                  ) : (
                    walletsList.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} (current bal: {formatNairaFromKobo(w.balance_kobo || '0')})
                      </option>
                    ))
                  )
                ) : beneficiariesList.length === 0 ? (
                  <option value="">No beneficiaries yet — go back to Recipients or skip</option>
                ) : (
                  beneficiariesList.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.bank_name} &bull; {b.account_number_masked})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="kyc-field">
              <label htmlFor="setup-rule-value">Allocation Method &amp; Value *</label>
              <div className="setup-alloc-pills" role="tablist" aria-label="Allocation Method">
                <button
                  type="button"
                  role="tab"
                  aria-selected={ruleAllocationType === 'FIXED'}
                  className={`setup-alloc-pill${ruleAllocationType === 'FIXED' ? ' active' : ''}`}
                  onClick={() => setRuleAllocationType('FIXED')}
                >
                  Fix Amount (&#8358;)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={ruleAllocationType === 'PERCENTAGE'}
                  className={`setup-alloc-pill${ruleAllocationType === 'PERCENTAGE' ? ' active' : ''}`}
                  onClick={() => setRuleAllocationType('PERCENTAGE')}
                >
                  Percentage (%)
                </button>
              </div>
              <input
                id="setup-rule-value"
                type="text"
                inputMode="decimal"
                value={ruleValue}
                onChange={(e) => setRuleValue(e.target.value)}
                placeholder={ruleAllocationType === 'FIXED' ? 'e.g ₦30,000' : 'e.g 20'}
              />
            </div>
          </div>
        )}

        {activeStep < 3 ? (
          <div className="setup-modal-footer-actions">
            <button
              type="button"
              className="auth-welcome-secondary-btn"
              disabled={busy || submittingStep}
              onClick={handleSecondaryAction}
            >
              {activeStep === 0 ? 'Skip' : 'Go Back'}
            </button>
            <button
              type="button"
              className="kyc-continue-btn"
              style={{ marginTop: 0 }}
              disabled={busy || submittingStep}
              onClick={handleNext}
            >
              {submittingStep
                ? 'Saving...'
                : activeStep === 2
                  ? 'Create Split Rule'
                  : 'Next'}
            </button>
          </div>
        ) : (
          <div style={{ paddingTop: '0.5rem' }}>
            <button
              type="button"
              className="kyc-continue-btn"
              style={{ marginTop: 0, width: '100%' }}
              disabled={busy || submittingStep}
              onClick={handleNext}
            >
              {submittingStep ? 'Saving...' : 'Complete Setup & Launch Dashboard'}
            </button>
          </div>
        )}
      </div>
    </section>
  );

  if (!isModal) {
    return wizardContent;
  }

  return (
    <div
      className="setup-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose) onClose();
      }}
    >
      {wizardContent}
    </div>
  );
}


export function CreateNewWalletModal({
  open,
  editMode = false,
  initialValues = null,
  busy = false,
  onClose,
  onGoHome,
  onSubmitWallet,
}) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Emergency');
  const [target, setTarget] = useState('');
  const [noTarget, setNoTarget] = useState(false);
  const [accentColor, setAccentColor] = useState('green');
  const [localError, setLocalError] = useState('');
  const [createdSuccess, setCreatedSuccess] = useState(false);

  useEffect(() => {
    if (!open) {
      setCreatedSuccess(false);
      return;
    }
    setLocalError('');
    setCreatedSuccess(false);
    if (initialValues) {
      setName(initialValues.name || '');
      setCategory(initialValues.category || 'Emergency');
      setTarget(initialValues.target_naira || '');
      setNoTarget(Boolean(initialValues.no_target));
      setAccentColor(initialValues.accent_color || 'green');
    } else {
      setName('');
      setCategory('Emergency');
      setTarget('');
      setNoTarget(false);
      setAccentColor('green');
    }
  }, [open, initialValues]);

  if (!open) return null;

  const activeHex =
    WALLET_ACCENT_OPTIONS.find((opt) => opt.id === accentColor)?.hex || '#22C55E';

  const triggerSubmit = async (goToRules = false) => {
    setLocalError('');
    if (!name.trim()) {
      setLocalError('Please enter a wallet name.');
      return;
    }
    let targetKobo = undefined;
    if (!noTarget && target.trim()) {
      try {
        targetKobo = nairaInputToKoboString(target.replace(/[₦,\s]/g, ''));
      } catch (err) {
        setLocalError(err.message || 'Enter a valid target amount.');
        return;
      }
    }
    const isMobileCreateSuccess =
      typeof window !== 'undefined' &&
      window.innerWidth <= 480 &&
      !editMode &&
      !goToRules;

    const ok = await onSubmitWallet(
      {
        name: name.trim(),
        category: category || 'Emergency',
        target_amount_kobo: targetKobo,
        accent_color: accentColor,
      },
      { goToRules, keepOpenOnSuccess: isMobileCreateSuccess }
    );
    if (ok !== false && isMobileCreateSuccess) {
      setCreatedSuccess(true);
    }
  };

  if (createdSuccess) {
    return (
      <div
        className="ps-create-wallet-backdrop"
        role="presentation"
        onClick={(e) => {
          if (e.target === e.currentTarget && onClose) onClose();
        }}
      >
        <div
          className="ps-create-wallet-card ps-wallet-success-sheet fade-in"
          role="dialog"
          aria-modal="true"
          aria-labelledby="wallet-created-success-title"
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

          <h2 id="wallet-created-success-title" className="ps-wallet-success-title">
            Wallet Created Successfully
          </h2>
          <p className="ps-wallet-success-sub">
            Your wallet has been created successfully!
          </p>

          <div className="ps-create-wallet-actions">
            <button
              type="button"
              className="ps-cw-btn-save"
              onClick={onClose}
            >
              Close
            </button>
            <button
              type="button"
              className="ps-cw-btn-rule"
              onClick={() => {
                if (onClose) onClose();
                if (onGoHome) onGoHome();
              }}
            >
              Go Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="ps-create-wallet-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose) onClose();
      }}
    >
      <div
        className="ps-create-wallet-card fade-in"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-wallet-modal-title"
      >
        <div className="ps-create-wallet-wave" aria-hidden="true" />
        <button
          type="button"
          className="ps-create-wallet-close"
          aria-label="Close modal"
          onClick={onClose}
        >
          &times;
        </button>

        <h2 id="create-wallet-modal-title" className="ps-create-wallet-title">
          {editMode ? 'Edit Wallet' : 'Create New Wallet'}
        </h2>

        {localError && (
          <div className="alert alert-danger" style={{ marginBottom: '12px' }}>
            <span className="text-xs">{localError}</span>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            triggerSubmit(false);
          }}
        >
          <div className="ps-create-wallet-grid">
            <div className="kyc-field">
              <label htmlFor="cw-name">Wallet Name *</label>
              <input
                id="cw-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g Children school fees"
              />
            </div>

            <div className="kyc-field">
              <label htmlFor="cw-cat">Select Category</label>
              <select
                id="cw-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                {WALLET_CATEGORY_OPTIONS.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="kyc-field">
              <label htmlFor="cw-target">Budget Target Amount (₦)</label>
              <input
                id="cw-target"
                type="text"
                inputMode="decimal"
                disabled={noTarget}
                value={noTarget ? '' : target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="e.g ₦1,500,000"
              />
              <label className="setup-checkbox-row" htmlFor="cw-no-target">
                <input
                  id="cw-no-target"
                  type="checkbox"
                  checked={noTarget}
                  onChange={(e) => setNoTarget(e.target.checked)}
                />
                <span>No Targeted Amount</span>
              </label>
            </div>

            <div className="kyc-field">
              <label htmlFor="cw-color">Accent Color</label>
              <div className="setup-color-select-wrap">
                <span
                  className="setup-color-swatch"
                  style={{ backgroundColor: activeHex }}
                  aria-hidden="true"
                />
                <select
                  id="cw-color"
                  value={accentColor}
                  onChange={(e) => setAccentColor(e.target.value)}
                >
                  {WALLET_ACCENT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="ps-create-wallet-actions">
            <button
              type="submit"
              className="ps-cw-btn-save"
              disabled={busy}
            >
              {busy ? 'Saving...' : 'Save'}
            </button>
            <button
              type="button"
              className="ps-cw-btn-rule"
              disabled={busy}
              onClick={() => triggerSubmit(true)}
            >
              {busy ? 'Saving...' : 'Create Rule'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
