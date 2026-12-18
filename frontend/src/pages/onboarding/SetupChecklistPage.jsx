import React, { useEffect, useState } from 'react';
import { walletsService } from '../../services/walletsService';
import { beneficiariesService } from '../../services/beneficiariesService';
import { rulesService } from '../../services/rulesService';
import { ApiAlert } from '../../components/States';

const ACCENT_COLORS = [
  { id: 'green', label: 'Green', hex: '#16A34A' },
  { id: 'blue', label: 'Blue', hex: '#2094F3' },
  { id: 'crimson', label: 'Crimson', hex: '#DC2626' },
  { id: 'amber', label: 'Amber', hex: '#D97706' },
  { id: 'purple', label: 'Purple', hex: '#7C3AED' },
];

const FALLBACK_BANKS = [
  { code: '232', name: 'Sterling Bank' },
  { code: '057', name: 'Zenith Bank PLC' },
  { code: '050', name: 'Eco Bank' },
  { code: '301', name: 'Jaiz Bank' },
  { code: '058', name: 'GTBank' },
  { code: '044', name: 'Access Bank' },
  { code: '011', name: 'First Bank' },
  { code: '033', name: 'UBA' },
];

function parseNairaToKobo(raw) {
  const digits = String(raw || '').replace(/[^0-9.]/g, '');
  const val = parseFloat(digits);
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.round(val * 100);
}

export function SetupChecklistPage({ navigate }) {
  // Wizard step: 1 = Income Salary Info, 2 = Wallet, 3 = Beneficiary, 4 = Create Split Rule
  const [step, setStep] = useState(1);
  const [stepperExpanded, setStepperExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Existing + newly created items
  const [wallets, setWallets] = useState([]);
  const [beneficiaries, setBeneficiaries] = useState([]);
  const [banks, setBanks] = useState(FALLBACK_BANKS);

  // Frame 1: Income Salary Info
  const [employer, setEmployer] = useState('');
  const [monthlySalary, setMonthlySalary] = useState('');
  const [payday, setPayday] = useState('');

  // Frame 2: Create First Wallet
  const [walletName, setWalletName] = useState('');
  const [walletCategory, setWalletCategory] = useState('Emergency');
  const [targetAmount, setTargetAmount] = useState('');
  const [noTarget, setNoTarget] = useState(false);
  const [accentColor, setAccentColor] = useState('green');

  // Frame 3: Create First Recipient/Beneficiary
  const [bankCode, setBankCode] = useState('');
  const [bankName, setBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [resolvedName, setResolvedName] = useState('');
  const [resolving, setResolving] = useState(false);
  const [benCategory, setBenCategory] = useState('');
  const [narration, setNarration] = useState('');

  // Frames 4 & 5: Create Split Rule
  const [ruleName, setRuleName] = useState('');
  const [priority, setPriority] = useState('10');
  const [destinationType, setDestinationType] = useState('WALLET'); // 'WALLET' | 'BENEFICIARY'
  const [selectedWalletId, setSelectedWalletId] = useState('');
  const [selectedBeneficiaryId, setSelectedBeneficiaryId] = useState('');
  const [allocationMethod, setAllocationMethod] = useState('FIXED'); // 'FIXED' | 'PERCENTAGE'
  const [allocationValue, setAllocationValue] = useState('');

  // Frames 6 & 7: Bottom-Sheet Overlays
  const [overlayModal, setOverlayModal] = useState(null); // null | 'BENEFICIARY' | 'WALLET'

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [wRes, bRes, bankRes] = await Promise.allSettled([
          walletsService.list(),
          beneficiariesService.list(),
          beneficiariesService.listBanks(),
        ]);
        if (!active) return;
        if (wRes.status === 'fulfilled') {
          const list = Array.isArray(wRes.value) ? wRes.value : wRes.value?.items || [];
          setWallets(list);
          if (list[0]?.id) setSelectedWalletId(String(list[0].id));
        }
        if (bRes.status === 'fulfilled') {
          const list = Array.isArray(bRes.value) ? bRes.value : bRes.value?.items || [];
          setBeneficiaries(list);
          if (list[0]?.id) setSelectedBeneficiaryId(String(list[0].id));
        }
        if (bankRes.status === 'fulfilled') {
          const list = Array.isArray(bankRes.value) ? bankRes.value : bankRes.value?.items || [];
          if (list.length > 0) setBanks(list);
        }
      } catch {
        // Keep safe defaults
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Auto-resolve 10-digit account number
  useEffect(() => {
    const cleanAcct = accountNumber.replace(/\D/g, '');
    if (cleanAcct.length !== 10 || !bankCode) {
      setResolvedName('');
      return;
    }
    let cancelled = false;
    setResolving(true);
    beneficiariesService
      .resolveAccount({ bank_code: bankCode, account_number: cleanAcct })
      .then((res) => {
        if (!cancelled) {
          setResolvedName(res?.account_name || res?.name || 'Verified Account');
        }
      })
      .catch(() => {
        if (!cancelled) setResolvedName('');
      })
      .finally(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accountNumber, bankCode]);

  const handleBack = () => {
    setError(null);
    if (step > 1) {
      setStep((s) => s - 1);
    } else {
      navigate('/dashboard');
    }
  };

  // Step 1 Submit -> Frame 2
  const handleSaveIncome = (e) => {
    e.preventDefault();
    setError(null);
    if (typeof window !== 'undefined') {
      localStorage.setItem(
        'paysplit_salary_profile',
        JSON.stringify({
          employer: employer.trim(),
          monthly_salary_kobo: parseNairaToKobo(monthlySalary),
          payday,
        })
      );
    }
    setStep(2);
  };

  // Step 2 Submit -> Create Wallet & advance to Frame 3
  const handleCreateWallet = async (e) => {
    e.preventDefault();
    setError(null);
    if (!walletName.trim()) {
      setError({ message: 'Please enter a wallet name.' });
      return;
    }
    setLoading(true);
    try {
      const targetKobo = noTarget ? null : parseNairaToKobo(targetAmount) || null;
      const created = await walletsService.create({
        name: walletName.trim(),
        category: walletCategory || 'Emergency',
        target_amount_kobo: targetKobo,
        accent_color: accentColor,
      });
      if (created?.id) {
        setWallets((prev) => [created, ...prev]);
        setSelectedWalletId(String(created.id));
        if (!ruleName) setRuleName(`${created.name} Buffer`);
      }
      setStep(3);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  // Step 3 Submit -> Create Beneficiary & advance to Frame 4/5
  const handleCreateBeneficiary = async (e) => {
    e.preventDefault();
    setError(null);
    const cleanAcct = accountNumber.replace(/\D/g, '');
    if (!bankCode || cleanAcct.length !== 10) {
      setError({ message: 'Select a bank and enter a 10-digit account number.' });
      return;
    }
    setLoading(true);
    try {
      const chosenBank = banks.find((b) => String(b.code) === String(bankCode));
      const created = await beneficiariesService.create({
        account_name: resolvedName || 'Recipient Beneficiary',
        account_number: cleanAcct,
        bank_code: bankCode,
        bank_name: chosenBank?.name || bankName || 'Bank',
        category: benCategory || 'Family',
        narration: narration.trim() || undefined,
      });
      if (created?.id) {
        setBeneficiaries((prev) => [created, ...prev]);
        setSelectedBeneficiaryId(String(created.id));
      }
      setStep(4);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  // Step 4/5 Submit -> Create Split Rule & Complete Setup
  const handleCompleteSetup = async (e) => {
    e.preventDefault();
    setError(null);
    const isWallet = destinationType === 'WALLET';
    const targetId = isWallet ? selectedWalletId : selectedBeneficiaryId;
    if (!targetId) {
      setError({
        message: isWallet ? 'Please choose a target wallet.' : 'Please choose a beneficiary.',
      });
      return;
    }

    const numericVal = parseFloat(String(allocationValue || '').replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(numericVal) || numericVal <= 0) {
      setError({ message: 'Enter a valid allocation amount or percentage.' });
      return;
    }

    setLoading(true);
    try {
      const payload = {
        name: ruleName.trim() || 'Salary Partition Rule',
        priority: Number(priority) || 10,
        destination_type: isWallet ? 'WALLET' : 'BENEFICIARY',
        wallet_id: isWallet ? Number(targetId) || targetId : null,
        beneficiary_id: !isWallet ? Number(targetId) || targetId : null,
        rule_type: allocationMethod,
        fixed_amount_kobo: allocationMethod === 'FIXED' ? Math.round(numericVal * 100) : null,
        percentage_bps: allocationMethod === 'PERCENTAGE' ? Math.round(numericVal * 100) : null,
      };
      const created = await rulesService.create(payload);
      if (created?.id) {
        try {
          await rulesService.confirm(created.id);
        } catch {
          // Rule already active
        }
      }
      if (typeof window !== 'undefined') {
        localStorage.setItem('paysplit_setup_completed', 'true');
      }
      navigate('/dashboard');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const selectedWallet = wallets.find((w) => String(w.id) === String(selectedWalletId));
  const selectedBeneficiary = beneficiaries.find(
    (b) => String(b.id) === String(selectedBeneficiaryId)
  );
  const selectedColorObj =
    ACCENT_COLORS.find((c) => c.id === accentColor) || ACCENT_COLORS[0];

  const stepNodes = [
    { num: 1, label: 'Income', icon: '💼' },
    { num: 2, label: 'Wallet', icon: '💰' },
    { num: 3, label: 'Beneficiary', icon: '👥' },
    { num: 4, label: 'Split Rule', icon: '⚡' },
  ];

  return (
    <div className="ps-setup-stage">
      <div className="ps-setup-card">
        {/* Top-Left Circular Back Button */}
        <div className="ps-setup-topbar">
          <button
            type="button"
            className="auth-mobile-back-btn"
            aria-label="Go back"
            onClick={handleBack}
          >
            &larr;
          </button>
        </div>

        {/* Shared Centered Wizard Header */}
        <header className="ps-setup-header">
          <h1 className="ps-setup-title">Configure your Salary Partitions</h1>
          <p className="ps-setup-subtitle">
            Complete 4 steps to activate automated payroll distribution.
          </p>
        </header>

        {/* Horizontal 4-Node Stepper Pill Bar */}
        <div className="ps-setup-stepper-box">
          <div className="ps-setup-stepper-row">
            {stepNodes.map((node, idx) => {
              const active = step >= node.num;
              return (
                <React.Fragment key={node.num}>
                  <button
                    type="button"
                    className={`ps-setup-step-node${active ? ' active' : ''}`}
                    onClick={() => setStep(node.num)}
                    aria-label={node.label}
                  >
                    <span aria-hidden="true">{node.icon}</span>
                  </button>
                  {idx < stepNodes.length - 1 && (
                    <span
                      className={`ps-setup-step-line${step > node.num ? ' active' : ''}`}
                      aria-hidden="true"
                    />
                  )}
                </React.Fragment>
              );
            })}
            <button
              type="button"
              className="ps-setup-stepper-chevron"
              aria-label="Toggle step details"
              onClick={() => setStepperExpanded((v) => !v)}
            >
              {stepperExpanded ? '⌃' : '⌄'}
            </button>
          </div>
          {stepperExpanded && (
            <div className="ps-setup-stepper-legend">
              <span>1. Income</span>
              <span>2. Wallet</span>
              <span>3. Beneficiary</span>
              <span>4. Split Rule</span>
            </div>
          )}
        </div>

        <ApiAlert error={error} />

        {/* FRAME 1: Income Salary Info */}
        {step === 1 && (
          <form onSubmit={handleSaveIncome} className="ps-setup-form">
            <h2 className="ps-setup-section-heading">Salary Income Source</h2>

            <div className="auth-modal-field">
              <label htmlFor="setup-employer">Employer</label>
              <input
                id="setup-employer"
                type="text"
                required
                placeholder="Talent Nation"
                value={employer}
                onChange={(e) => setEmployer(e.target.value)}
              />
            </div>

            <div className="auth-modal-field">
              <label htmlFor="setup-salary">Monthly Salary Amount</label>
              <input
                id="setup-salary"
                type="text"
                inputMode="decimal"
                required
                placeholder="e.g ₦600,000"
                value={monthlySalary}
                onChange={(e) => setMonthlySalary(e.target.value)}
              />
            </div>

            <div className="auth-modal-field">
              <label htmlFor="setup-payday">Expected Payday of Month</label>
              <select
                id="setup-payday"
                required
                value={payday}
                onChange={(e) => setPayday(e.target.value)}
              >
                <option value="">Select</option>
                <option value="25">25th of every month</option>
                <option value="28">28th of every month</option>
                <option value="30">30th of every month</option>
                <option value="LAST">Last working day of month</option>
              </select>
            </div>

            <button type="submit" className="auth-confirm-btn ps-setup-cta">
              Next
            </button>
          </form>
        )}

        {/* FRAME 2: Create First Wallet */}
        {step === 2 && (
          <form onSubmit={handleCreateWallet} className="ps-setup-form">
            <h2 className="ps-setup-section-heading">Create First Wallet</h2>

            <div className="auth-modal-field">
              <label htmlFor="setup-wallet-name">Wallet Name*</label>
              <input
                id="setup-wallet-name"
                type="text"
                required
                placeholder="e.g Children School fees"
                value={walletName}
                onChange={(e) => setWalletName(e.target.value)}
              />
            </div>

            <div className="auth-modal-field">
              <label htmlFor="setup-wallet-cat">Select Category</label>
              <select
                id="setup-wallet-cat"
                value={walletCategory}
                onChange={(e) => setWalletCategory(e.target.value)}
              >
                <option value="Emergency">Emergency</option>
                <option value="Rent">Rent &amp; Housing</option>
                <option value="Education">Education / School Fees</option>
                <option value="Savings">General Savings</option>
                <option value="Lifestyle">Detty December / Lifestyle</option>
              </select>
            </div>

            <div className="auth-modal-field">
              <label htmlFor="setup-wallet-target">Budget Target Amount (₦)</label>
              <input
                id="setup-wallet-target"
                type="text"
                inputMode="decimal"
                disabled={noTarget}
                placeholder="e.g ₦1,500,000"
                value={targetAmount}
                onChange={(e) => setTargetAmount(e.target.value)}
              />
              <label className="ps-setup-checkbox-row">
                <input
                  type="checkbox"
                  checked={noTarget}
                  onChange={(e) => setNoTarget(e.target.checked)}
                />
                <span>No Targeted Amount</span>
              </label>
            </div>

            <div className="auth-modal-field">
              <label htmlFor="setup-wallet-color">Accent Color</label>
              <div className="ps-setup-color-select-wrap">
                <span
                  className="ps-setup-color-dot"
                  style={{ backgroundColor: selectedColorObj.hex }}
                  aria-hidden="true"
                />
                <select
                  id="setup-wallet-color"
                  value={accentColor}
                  onChange={(e) => setAccentColor(e.target.value)}
                >
                  {ACCENT_COLORS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button type="submit" className="auth-confirm-btn ps-setup-cta" disabled={loading}>
              {loading ? 'Creating Wallet...' : 'Next'}
            </button>
          </form>
        )}

        {/* FRAME 3: Create first Recipient/Beneficiary */}
        {step === 3 && (
          <form onSubmit={handleCreateBeneficiary} className="ps-setup-form">
            <h2 className="ps-setup-section-heading">Create first Recipient/Beneficiary</h2>

            <div className="auth-modal-field">
              <label htmlFor="setup-bank">Bank Name</label>
              <select
                id="setup-bank"
                required
                value={bankCode}
                onChange={(e) => {
                  const code = e.target.value;
                  setBankCode(code);
                  const found = banks.find((b) => String(b.code) === String(code));
                  setBankName(found?.name || '');
                }}
              >
                <option value="">e.g sterling</option>
                {banks.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="auth-modal-field">
              <label htmlFor="setup-acct-num">Account Number(10 digits)</label>
              <input
                id="setup-acct-num"
                type="text"
                inputMode="numeric"
                maxLength={10}
                required
                placeholder="10 digits number"
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
              />
              {resolving && (
                <p className="ps-setup-resolved-hint">Verifying account name...</p>
              )}
              {!resolving && resolvedName && (
                <p className="ps-setup-resolved-ok">
                  <span>{resolvedName}</span>
                  <span className="ps-setup-check-badge" aria-hidden="true">&#10003;</span>
                </p>
              )}
            </div>

            <div className="auth-modal-field">
              <label htmlFor="setup-ben-cat">Select Category</label>
              <select
                id="setup-ben-cat"
                value={benCategory}
                onChange={(e) => setBenCategory(e.target.value)}
              >
                <option value="">Select</option>
                <option value="Family">Family Support</option>
                <option value="Rent">Landlord / Rent</option>
                <option value="Utilities">Bills &amp; Utilities</option>
                <option value="Other">Other</option>
              </select>
            </div>

            <div className="auth-modal-field">
              <label htmlFor="setup-narration">Payment Narration / Reference Note (optional)</label>
              <textarea
                id="setup-narration"
                rows={3}
                placeholder="e.g Payment for rent"
                value={narration}
                onChange={(e) => setNarration(e.target.value)}
              />
            </div>

            <button type="submit" className="auth-confirm-btn ps-setup-cta" disabled={loading}>
              {loading ? 'Saving Beneficiary...' : 'Create Split Rule'}
            </button>
          </form>
        )}

        {/* FRAMES 4 & 5: Create Split Rule (Move to Wallet / Send to Beneficiary) */}
        {step === 4 && (
          <form onSubmit={handleCompleteSetup} className="ps-setup-form">
            <h2 className="ps-setup-section-heading">Create Split Rule</h2>

            <div className="auth-modal-field">
              <label htmlFor="setup-rule-name">Rule Name</label>
              <input
                id="setup-rule-name"
                type="text"
                required
                placeholder="e.g Emergency Buffer"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
              />
            </div>

            <div className="auth-modal-field">
              <label htmlFor="setup-priority">Priority</label>
              <select
                id="setup-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="10">10</option>
                <option value="20">20</option>
                <option value="30">30</option>
                <option value="40">40</option>
              </select>
            </div>

            <div className="auth-modal-field">
              <label>Destination Type *</label>
              <div className="ps-setup-dest-cards">
                <button
                  type="button"
                  className={`ps-setup-dest-card${destinationType === 'WALLET' ? ' selected' : ''}`}
                  onClick={() => setDestinationType('WALLET')}
                >
                  <span className="ps-setup-dest-icon" aria-hidden="true">&#128188;</span>
                  <span className="ps-setup-dest-copy">
                    <strong>Move to Wallet</strong>
                    <small>Internal budget, savings account.</small>
                  </span>
                  <span
                    className={`ps-setup-radio-dot${destinationType === 'WALLET' ? ' checked' : ''}`}
                  />
                </button>

                <button
                  type="button"
                  className={`ps-setup-dest-card${destinationType === 'BENEFICIARY' ? ' selected' : ''}`}
                  onClick={() => setDestinationType('BENEFICIARY')}
                >
                  <span className="ps-setup-dest-icon" aria-hidden="true">&#128101;</span>
                  <span className="ps-setup-dest-copy">
                    <strong>Send to Beneficiary</strong>
                    <small>External bank payout</small>
                  </span>
                  <span
                    className={`ps-setup-radio-dot${destinationType === 'BENEFICIARY' ? ' checked' : ''}`}
                  />
                </button>
              </div>
            </div>

            {destinationType === 'WALLET' ? (
              <div className="auth-modal-field">
                <label>Select Wallet</label>
                <button
                  type="button"
                  className="ps-setup-picker-trigger"
                  onClick={() => setOverlayModal('WALLET')}
                >
                  <span>{selectedWallet ? selectedWallet.name : 'Select'}</span>
                  <span aria-hidden="true">&#8964;</span>
                </button>
              </div>
            ) : (
              <div className="auth-modal-field">
                <label>Select Beneficiary</label>
                <button
                  type="button"
                  className="ps-setup-picker-trigger"
                  onClick={() => setOverlayModal('BENEFICIARY')}
                >
                  <span>
                    {selectedBeneficiary
                      ? selectedBeneficiary.account_name || selectedBeneficiary.name
                      : 'Select'}
                  </span>
                  <span aria-hidden="true">&#8964;</span>
                </button>
              </div>
            )}

            <div className="auth-modal-field">
              <label htmlFor="setup-alloc-val">Allocation Method &amp; Value</label>
              <div className="ps-setup-alloc-row">
                <select
                  aria-label="Allocation method"
                  value={allocationMethod}
                  onChange={(e) => setAllocationMethod(e.target.value)}
                >
                  <option value="FIXED">Fixed</option>
                  <option value="PERCENTAGE">Percentage</option>
                </select>
                <input
                  id="setup-alloc-val"
                  type="text"
                  inputMode="decimal"
                  required
                  placeholder={allocationMethod === 'FIXED' ? 'amount in naira' : 'e.g 15'}
                  value={allocationValue}
                  onChange={(e) => setAllocationValue(e.target.value)}
                />
              </div>
            </div>

            <button type="submit" className="auth-confirm-btn ps-setup-cta" disabled={loading}>
              {loading ? 'Completing Setup...' : 'Complete Setup & Launch Dashboard'}
            </button>
          </form>
        )}
      </div>

      {/* FRAME 6: Overlay Select Beneficiary */}
      {overlayModal === 'BENEFICIARY' && (
        <div
          className="ps-setup-overlay-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="choose-ben-title"
          onClick={() => setOverlayModal(null)}
        >
          <div className="ps-setup-overlay-sheet" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="ps-setup-overlay-close"
              aria-label="Close beneficiary selector"
              onClick={() => setOverlayModal(null)}
            >
              &times;
            </button>
            <h3 id="choose-ben-title" className="ps-setup-overlay-title">
              Choose Beneficiary
            </h3>
            <p className="ps-setup-overlay-subtitle">
              Select the beneficiary you want to add to the split rule
            </p>

            <div className="ps-setup-overlay-list">
              {(beneficiaries.length > 0
                ? beneficiaries
                : [
                    { id: 'demo-1', account_name: 'Funke Adebayo', bank_name: 'Zenith Bank PLC' },
                    { id: 'demo-2', account_name: 'Yinka Jinadu', bank_name: 'Eco Bank' },
                    { id: 'demo-3', account_name: 'Ebuka Idris', bank_name: 'Sterling Bank' },
                    { id: 'demo-4', account_name: 'James Andrew', bank_name: 'Jaiz bank' },
                  ]
              ).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className="ps-setup-overlay-item"
                  onClick={() => {
                    setSelectedBeneficiaryId(String(b.id));
                    setOverlayModal(null);
                  }}
                >
                  <div>
                    <strong>{b.account_name || b.name}</strong>
                    <span>{b.bank_name || 'Bank'}</span>
                  </div>
                  <span className="ps-setup-overlay-chevron" aria-hidden="true">&rsaquo;</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* FRAME 7: Overlay Select Wallet */}
      {overlayModal === 'WALLET' && (
        <div
          className="ps-setup-overlay-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="choose-wallet-title"
          onClick={() => setOverlayModal(null)}
        >
          <div className="ps-setup-overlay-sheet" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="ps-setup-overlay-close"
              aria-label="Close wallet selector"
              onClick={() => setOverlayModal(null)}
            >
              &times;
            </button>
            <h3 id="choose-wallet-title" className="ps-setup-overlay-title">
              Choose Wallet
            </h3>
            <p className="ps-setup-overlay-subtitle">
              Select the wallet you want to add to the split rule
            </p>

            <div className="ps-setup-overlay-list">
              {(wallets.length > 0
                ? wallets
                : [
                    { id: 'w-1', name: 'Detty December', accent_color: 'green' },
                    { id: 'w-2', name: 'Emergency Vault', accent_color: 'crimson' },
                    { id: 'w-3', name: 'Rent Savings', accent_color: 'blue' },
                  ]
              ).map((w, idx) => {
                const colorObj =
                  ACCENT_COLORS.find((c) => c.id === w.accent_color) ||
                  ACCENT_COLORS[idx % ACCENT_COLORS.length];
                return (
                  <button
                    key={w.id}
                    type="button"
                    className="ps-setup-overlay-item"
                    onClick={() => {
                      setSelectedWalletId(String(w.id));
                      setOverlayModal(null);
                    }}
                  >
                    <div className="ps-setup-overlay-wallet-row">
                      <span
                        className="ps-setup-wallet-swatch"
                        style={{ backgroundColor: colorObj.hex }}
                        aria-hidden="true"
                      />
                      <strong>{w.name}</strong>
                    </div>
                    <span className="ps-setup-overlay-chevron" aria-hidden="true">&rsaquo;</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
