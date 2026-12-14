import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiAlert, EmptyState, LoadingBlock, Modal, StatusBadge } from '../../components/States';
import { beneficiariesService } from '../../services/beneficiariesService';
import { formatNairaFromKobo, formatPercentFromBps, formatUtcDateTime } from '../../utils/kobo';

const BEN_CATEGORY_OPTIONS = [
  'Emergency',
  'Food & Drinks',
  'Savings',
  'Rent',
  'Family',
  'Bills',
  'General',
];

function formatShortMonthDay(isoStr) {
  if (!isoStr) return 'Nov 25';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return 'Nov 25';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatReceiptShortDate(isoStr) {
  if (!isoStr) return '24 Dec , 2025';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '24 Dec , 2025';
  const day = d.getDate();
  const mon = d.toLocaleDateString('en-US', { month: 'short' });
  const yr = d.getFullYear();
  return `${day} ${mon} , ${yr}`;
}

export function BeneficiariesPage({ navigate }) {
  const [beneficiaries, setBeneficiaries] = useState([]);
  const [banks, setBanks] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [transfers, setTransfers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  // Mobile navigation & overlay states (<= 480px, Screenshot 165516)
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [mobileTransferDetail, setMobileTransferDetail] = useState(null);
  const [benCreatedSuccess, setBenCreatedSuccess] = useState(false);
  const lastResolvedKeyRef = useRef('');

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [form, setForm] = useState({
    name: '',
    category: 'Emergency',
    bank_code: '',
    bank_name: '',
    account_number: '',
    account_name: '',
    default_narration: '',
  });
  const [resolving, setResolving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [listRes, bankRes] = await Promise.all([
        beneficiariesService.list(),
        beneficiariesService.listBanks().catch(() => ({ items: [] })),
      ]);
      const items = listRes.items || [];
      setBeneficiaries(items);
      setBanks(bankRes.items || []);
      if (items.length > 0 && (!selectedId || !items.some((b) => b.id === selectedId))) {
        setSelectedId(items[0].id);
      } else if (items.length === 0) {
        setSelectedId(null);
        setDetail(null);
        setTransfers([]);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  const loadDetail = useCallback(async (id) => {
    if (!id) return;
    try {
      const [d, t] = await Promise.all([
        beneficiariesService.get(id),
        beneficiariesService.getTransfers(id, 1, 20),
      ]);
      setDetail(d);
      setTransfers(t.items || []);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const openCreate = () => {
    setEditTarget(null);
    setBenCreatedSuccess(false);
    lastResolvedKeyRef.current = '';
    const defaultBank = banks[0] || { code: '', name: '' };
    setForm({
      name: '',
      category: 'Emergency',
      bank_code: defaultBank.code || '',
      bank_name: defaultBank.name || '',
      account_number: '',
      account_name: '',
      default_narration: '',
    });
    setModalOpen(true);
  };

  const openEdit = () => {
    if (!detail) return;
    setEditTarget(detail);
    setBenCreatedSuccess(false);
    setForm({
      name: detail.name || '',
      category: detail.category || 'Emergency',
      bank_code: detail.bank_code || '',
      bank_name: detail.bank_name || '',
      account_number: '',
      account_name: detail.account_name || '',
      default_narration: detail.default_narration || '',
    });
    setModalOpen(true);
  };

  // Auto-resolve 10-digit NUBAN when bank_code & 10 digits are present
  useEffect(() => {
    if (!modalOpen || editTarget) return;
    const acct = form.account_number.trim();
    if (!form.bank_code || !/^\d{10}$/.test(acct)) return;
    const key = `${form.bank_code}:${acct}`;
    if (lastResolvedKeyRef.current === key) return;
    lastResolvedKeyRef.current = key;
    let cancelled = false;
    (async () => {
      setResolving(true);
      try {
        const res = await beneficiariesService.resolveAccount({
          bank_code: form.bank_code,
          account_number: acct,
        });
        if (!cancelled && res?.account_name) {
          setForm((prev) => ({
            ...prev,
            account_name: res.account_name,
            bank_name: res.bank_name || prev.bank_name,
            name: prev.name || res.account_name,
          }));
        }
      } catch {
        // user can still click Resolve Name or enter manually
      } finally {
        if (!cancelled) setResolving(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [modalOpen, editTarget, form.bank_code, form.account_number]);

  const handleResolve = async () => {
    if (!form.bank_code || !/^\d{10}$/.test(form.account_number.trim())) {
      setError({ message: 'Select a bank and enter a valid 10-digit NUBAN account number before resolving.' });
      return;
    }
    setError(null);
    setResolving(true);
    try {
      const res = await beneficiariesService.resolveAccount({
        bank_code: form.bank_code,
        account_number: form.account_number.trim(),
      });
      setForm((prev) => ({
        ...prev,
        account_name: res.account_name,
        bank_name: res.bank_name || prev.bank_name,
        name: prev.name || res.account_name,
      }));
    } catch (err) {
      setError(err);
    } finally {
      setResolving(false);
    }
  };

  const submitBeneficiary = async ({ goToRules = false } = {}) => {
    setError(null);
    setBusy(true);
    try {
      const displayName = form.account_name.trim() || form.name.trim();
      if (editTarget) {
        await beneficiariesService.update(editTarget.id, {
          name: displayName,
          category: form.category.trim() || undefined,
          default_narration: form.default_narration.trim() || undefined,
        });
        setNotice('Beneficiary updated.');
        setModalOpen(false);
      } else {
        const created = await beneficiariesService.create({
          name: displayName,
          category: form.category.trim() || undefined,
          bank_code: form.bank_code,
          bank_name: form.bank_name,
          account_number: form.account_number.trim(),
          account_name: displayName,
          default_narration: form.default_narration.trim() || undefined,
        });
        setSelectedId(created.id);
        setNotice('Beneficiary saved securely (AES-256-GCM encrypted).');
        const isMobileCreateSuccess =
          typeof window !== 'undefined' && window.innerWidth <= 480 && !goToRules;
        if (isMobileCreateSuccess) {
          setModalOpen(false);
          setBenCreatedSuccess(true);
        } else {
          setModalOpen(false);
        }
      }
      await loadAll();
      if (selectedId) await loadDetail(selectedId);
      if (goToRules) {
        navigate('/split-rules');
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    await submitBeneficiary({ goToRules: false });
  };

  const handleArchive = async () => {
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      await beneficiariesService.archive(detail.id);
      setNotice(`Beneficiary "${detail.name}" archived.`);
      setMobileDetailOpen(false);
      setSelectedId(null);
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyText = (val, label) => {
    if (!val) return;
    navigator.clipboard?.writeText(val);
    setNotice(`${label} copied to clipboard.`);
  };

  const groupedMobileTransfers = useMemo(() => {
    const order = [];
    const map = new Map();
    transfers.slice(0, 15).forEach((item, idx) => {
      const d = item.created_at ? new Date(item.created_at) : null;
      const month =
        d && !Number.isNaN(d.getTime())
          ? d.toLocaleDateString('en-US', { month: 'long' })
          : 'January';
      if (!map.has(month)) {
        map.set(month, []);
        order.push(month);
      }
      map.get(month).push({ item, idx });
    });
    return order.map((month) => ({ month, rows: map.get(month) }));
  }, [transfers]);

  const totalAllocatedBeneficiaryKobo = useMemo(() => {
    if (detail?.total_allocated_kobo) return detail.total_allocated_kobo;
    const sum = transfers.reduce((acc, tr) => {
      try {
        return acc + BigInt(tr.amount_kobo || '0');
      } catch {
        return acc;
      }
    }, 0n);
    return String(sum);
  }, [detail, transfers]);

  const isStandaloneList =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('from') === 'dashboard';

  if (loading) return <LoadingBlock label="Loading beneficiaries..." />;

  return (
    <div className="ps-page-shell ps-ben-shell">
      {/* =====================================================================
          MOBILE-ONLY FIGMA BENEFICIARIES SCREENS (<= 480px, Screenshot 165516)
         ===================================================================== */}
      <div className="ps-mobile-ben-root">
        {/* FRAME 6: History - Details (Beneficiary Transfer Receipt) */}
        {mobileTransferDetail ? (
          <div className="ps-mobile-ben-subpage fade-in">
            <header className="ps-mobile-tx-details-header">
              <button
                type="button"
                className="auth-mobile-back-btn"
                aria-label="Back to Beneficiary Details"
                onClick={() => setMobileTransferDetail(null)}
              >
                &larr;
              </button>
              <h1>Details</h1>
            </header>

            <div className="ps-mobile-tx-details-card">
              <span className="ps-mobile-tx-cat-pill">
                {detail?.category || 'Salary'}
              </span>

              <div className="ps-mobile-tx-amt-row">
                <strong>{formatNairaFromKobo(mobileTransferDetail.amount_kobo || '0')}</strong>
                <span className="ps-mobile-history-status success">
                  {mobileTransferDetail.status === 'FAILED' ? 'Failed' : 'Success'}
                </span>
              </div>

              <hr className="ps-mobile-tx-divider" />

              <div className="ps-mobile-tx-meta-list">
                <div className="ps-mobile-tx-meta-row">
                  <span>Reference No</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <strong>
                      {mobileTransferDetail.reference ||
                        `PAY-${String(mobileTransferDetail.id || '20261025-9901')
                          .slice(0, 13)
                          .toUpperCase()}`}
                    </strong>
                    <button
                      type="button"
                      className="ps-mobile-ben-copy-blue"
                      aria-label="Copy Reference No"
                      onClick={() =>
                        handleCopyText(
                          mobileTransferDetail.reference ||
                            `PAY-${String(mobileTransferDetail.id || '20261025-9901')
                              .slice(0, 13)
                              .toUpperCase()}`,
                          'Reference No'
                        )
                      }
                    >
                      <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                        <rect x="7" y="7" width="9" height="9" rx="2" stroke="currentColor" strokeWidth="1.7" />
                        <path
                          d="M4 13V5.5A1.5 1.5 0 0 1 5.5 4H13"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  </span>
                </div>

                <div className="ps-mobile-tx-meta-row">
                  <span>Date</span>
                  <strong>{formatReceiptShortDate(mobileTransferDetail.created_at)}</strong>
                </div>

                <div className="ps-mobile-tx-meta-row">
                  <span>Destination</span>
                  <strong>{mobileTransferDetail.narration || `Transfer to ${detail?.name || 'Beneficiary'}`}</strong>
                </div>
              </div>
            </div>
          </div>
        ) : mobileDetailOpen && detail ? (
          /* FRAMES 4 & 5: Beneficiary - Details & Actions Popover (Edit / Delete) */
          <div
            className="ps-mobile-ben-subpage fade-in"
            onClick={() => {
              if (mobileActionsOpen) setMobileActionsOpen(false);
            }}
          >
            <header className="ps-mobile-wd-header" style={{ padding: '0 0 14px' }}>
              <div className="ps-mobile-wd-head-left">
                <button
                  type="button"
                  className="auth-mobile-back-btn"
                  aria-label="Back to Beneficiaries"
                  onClick={() => {
                    setMobileActionsOpen(false);
                    setMobileDetailOpen(false);
                  }}
                >
                  &larr;
                </button>
                <h1>{detail.name}</h1>
              </div>

              <div className="ps-mobile-wd-menu-wrap" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="ps-mobile-wd-dots-btn"
                  aria-label="Beneficiary actions"
                  aria-expanded={mobileActionsOpen}
                  onClick={() => setMobileActionsOpen((v) => !v)}
                >
                  &#8942;
                </button>

                {mobileActionsOpen && (
                  <div className="ps-mobile-wd-popover" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMobileActionsOpen(false);
                        openEdit();
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      disabled={busy}
                      onClick={() => {
                        setMobileActionsOpen(false);
                        handleArchive();
                      }}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </header>

            {/* Unified Sky-Blue Gradient Summary Card */}
            <div className="ps-mobile-ben-detail-card">
              <span className="ps-mobile-wd-m-label">Total Allocated</span>
              <strong className="ps-mobile-wd-m-val">
                {formatNairaFromKobo(totalAllocatedBeneficiaryKobo)}
              </strong>
              <span className="ps-mobile-wd-m-sub">Cumulative Salary Split</span>

              <hr className="ps-mobile-tx-divider" style={{ margin: '10px 0' }} />

              <div className="ps-mobile-ben-detail-acct-row">
                <div>
                  <span className="ps-mobile-ben-meta-cap">Account No</span>
                  <div className="ps-mobile-ben-acct-num-row">
                    <strong>{detail.account_number_masked || '1029284756'}</strong>
                    <button
                      type="button"
                      className="ps-mobile-prof-copy-btn"
                      aria-label="Copy Account Number"
                      onClick={() =>
                        handleCopyText(detail.account_number_masked || '', 'Account number')
                      }
                    >
                      <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                        <rect x="7" y="7" width="9" height="9" rx="2" fill="currentColor" />
                        <path
                          d="M4 13V5.5A1.5 1.5 0 0 1 5.5 4H13"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  </div>
                </div>

                <span className="ps-mobile-tx-cat-pill" style={{ marginBottom: 0 }}>
                  {detail.category || 'Food & Drinks'}
                </span>
              </div>

              <div style={{ marginTop: '6px' }}>
                <span className="ps-mobile-ben-meta-cap">Bank Name:</span>
                <strong className="ps-mobile-ben-bank-val">{detail.bank_name}</strong>
              </div>
            </div>

            {/* Linked Rule Card */}
            <section className="ps-mobile-wd-section" style={{ padding: '16px 0' }}>
              <h2 className="ps-mobile-wd-sec-title">Linked Rule</h2>
              <div className="ps-mobile-wd-rule-card">
                <div className="ps-mobile-wd-rule-top">
                  <span>Allocation Method/Value</span>
                  <em>Last Modified: {formatShortMonthDay(detail.created_at)}, 2025</em>
                </div>
                <strong className="ps-mobile-wd-rule-val">
                  {detail.linked_rule
                    ? detail.linked_rule.allocation_type === 'PERCENTAGE'
                      ? formatPercentFromBps(detail.linked_rule.percentage_bps || 0)
                      : formatNairaFromKobo(detail.linked_rule.fixed_amount_kobo || '0')
                    : '20%'}
                </strong>
                <button
                  type="button"
                  className="ps-mobile-wd-reconfig-btn"
                  onClick={() => navigate('/split-rules')}
                >
                  <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path
                      d="M4 10a6 6 0 0 1 10.2-4.2L16 7.5M16 4v3.5h-3.5M16 10a6 6 0 0 1-10.2 4.2L4 12.5M4 16v-3.5h3.5"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>Reconfigure Rule</span>
                </button>
              </div>
            </section>

            {/* Transfer History Card */}
            <div className="ps-mobile-dest-recent-head" style={{ padding: '0 0 10px' }}>
              <h2>Transfer History</h2>
            </div>

            <div className="ps-mobile-dest-recent-card" style={{ margin: 0 }}>
              {groupedMobileTransfers.length === 0 ? (
                <div className="ps-mobile-dest-no-act">
                  No transfers dispatched to this beneficiary yet.
                </div>
              ) : (
                groupedMobileTransfers.map((group) => (
                  <div key={group.month} className="ps-mobile-dest-month-group">
                    <div className="ps-mobile-history-month-row">
                      <h3>{group.month}</h3>
                      <span className="ps-mobile-history-month-line" aria-hidden="true" />
                    </div>

                    <div className="ps-mobile-dest-act-list">
                      {group.rows.map(({ item, idx }) => {
                        const isGreen = idx !== 2;
                        const isRedAmt = idx === 0 || idx === 2;
                        const dateStr = item.created_at
                          ? new Date(item.created_at).toLocaleDateString('en-US', {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric',
                            })
                          : 'Jan 21, 2025';
                        return (
                          <button
                            key={item.id || idx}
                            type="button"
                            className="ps-mobile-history-row"
                            onClick={() => setMobileTransferDetail(item)}
                          >
                            <span
                              className={`ps-mobile-dest-act-icon ${isGreen ? 'green' : 'rose'}`}
                              aria-hidden="true"
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                                <path d="M3 3v5h5" />
                                <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                                <path d="M16 16h5v5" />
                              </svg>
                            </span>

                            <div className="ps-mobile-history-info">
                              <strong>{item.narration || `Transfer to ${detail.name}`}</strong>
                              <span>{dateStr}</span>
                            </div>

                            <div className="ps-mobile-history-right">
                              <span className={`ps-mobile-history-amt${isRedAmt ? ' red' : ''}`}>
                                -{formatNairaFromKobo(item.amount_kobo)}
                              </span>
                              <span className="ps-mobile-history-status success">
                                {item.status === 'FAILED' ? 'Failed' : 'Success'}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : beneficiaries.length === 0 ? (
          /* FRAME 2: Beneficiary - Empty State */
          <div className="ps-mobile-ben-empty-page">
            <header className="ps-mobile-ben-empty-header">
              <div className="ps-mobile-wd-head-left">
                <button
                  type="button"
                  className="auth-mobile-back-btn"
                  aria-label="Back to Wallets"
                  onClick={() => navigate('/wallets')}
                >
                  &larr;
                </button>
                <h1>Beneficiaries</h1>
              </div>

              <button
                type="button"
                className="ps-mobile-ben-add-link"
                onClick={openCreate}
              >
                Add
              </button>
            </header>

            <div className="ps-mobile-ben-empty-center">
              <svg width="112" height="78" viewBox="0 0 112 78" fill="none" aria-hidden="true">
                <rect x="30" y="6" width="68" height="16" rx="4" fill="#F1F5F9" />
                <circle cx="38" cy="14" r="3" fill="#CBD5E1" />
                <rect x="46" y="12" width="38" height="4" rx="2" fill="#E2E8F0" />

                <rect x="14" y="31" width="72" height="18" rx="4" fill="#E2E8F0" />
                <circle cx="23" cy="40" r="3.5" fill="#1E293B" />
                <rect x="32" y="38" width="42" height="4.5" rx="2.25" fill="#64748B" />

                <rect x="30" y="56" width="68" height="16" rx="4" fill="#F1F5F9" />
                <circle cx="38" cy="64" r="3" fill="#CBD5E1" />
                <rect x="46" y="62" width="38" height="4" rx="2" fill="#E2E8F0" />
              </svg>
              <p>No Saved Beneficiary Yet</p>
            </div>
          </div>
        ) : isStandaloneList ? (
          /* STANDALONE BENEFICIARIES SCREEN (Screenshot 171004, opened from Dashboard Quick Action) */
          <div className="ps-mobile-ben-standalone-page fade-in">
            <header className="ps-mobile-ben-empty-header" style={{ marginBottom: '18px' }}>
              <div className="ps-mobile-wd-head-left">
                <button
                  type="button"
                  className="auth-mobile-back-btn"
                  aria-label="Back to Dashboard"
                  onClick={() => navigate('/dashboard')}
                >
                  &larr;
                </button>
                <h1>Beneficiaries</h1>
              </div>

              <button
                type="button"
                className="ps-mobile-ben-add-link"
                onClick={openCreate}
              >
                Add
              </button>
            </header>

            <div className="ps-mobile-ben-cards-list">
              {beneficiaries.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className="ps-mobile-ben-list-card"
                  onClick={() => {
                    setSelectedId(b.id);
                    setMobileDetailOpen(true);
                  }}
                >
                  <div className="ps-mobile-ben-card-left">
                    <strong>{b.account_name || b.name}</strong>
                    <span>{b.bank_name}</span>
                  </div>

                  <div className="ps-mobile-ben-card-right">
                    <div className="ps-mobile-ben-next-col">
                      <span className="next-label">Next Split</span>
                      <span className="next-date-pill">{formatShortMonthDay(b.created_at)}</span>
                    </div>
                    <span className="ps-sr-picker-chev" aria-hidden="true">
                      &rsaquo;
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          /* FRAME 1: Destination — Beneficiary Overview */
          <div className="ps-mobile-ben-overview">
            <header className="ps-mobile-dest-header">
              <h1>Destination</h1>
            </header>

            <div className="ps-mobile-dest-body" style={{ paddingLeft: '20px', paddingRight: '20px' }}>
              <div className="ps-mobile-dest-switch-wrap" style={{ padding: '0 0 16px' }}>
                <div className="ps-mobile-dest-switch" role="tablist" aria-label="Destination type">
                  <button
                    type="button"
                    role="tab"
                    aria-selected="false"
                    className="ps-mobile-dest-tab"
                    onClick={() => navigate('/wallets')}
                  >
                    Wallet
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected="true"
                    className="ps-mobile-dest-tab active"
                  >
                    Beneficiary
                  </button>
                </div>
              </div>

              <div className="ps-mobile-ben-cards-list">
                {beneficiaries.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className="ps-mobile-ben-list-card"
                    onClick={() => {
                      setSelectedId(b.id);
                      setMobileDetailOpen(true);
                    }}
                  >
                    <div className="ps-mobile-ben-card-left">
                      <strong>{b.account_name || b.name}</strong>
                      <span>{b.bank_name}</span>
                    </div>

                    <div className="ps-mobile-ben-card-right">
                      <div className="ps-mobile-ben-next-col">
                        <span className="next-label">Next Split</span>
                        <span className="next-date-pill">{formatShortMonthDay(b.created_at)}</span>
                      </div>
                      <span className="ps-sr-picker-chev" aria-hidden="true">
                        &rsaquo;
                      </span>
                    </div>
                  </button>
                ))}
              </div>

              <div className="ps-mobile-create-wallet-row" style={{ paddingTop: '18px' }}>
                <button
                  type="button"
                  className="ps-mobile-create-wallet-btn"
                  onClick={openCreate}
                >
                  <span>+</span>
                  <span>Add Beneficiary</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          DESKTOP VIEW (> 480px)
         ===================================================================== */}
      <div className="stack-md ps-desktop-ben-view">
        <div className="row-between">
          <div>
            <h1>External Beneficiaries</h1>
            <p className="muted text-sm">
              Verified Nigerian bank accounts protected with AES-256-GCM encryption and blind-index duplicate detection.
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            + Add Beneficiary
          </button>
        </div>

        <ApiAlert error={error} onRetry={loadAll} onNavigate={navigate} />
        {notice && (
          <div className="alert alert-success" role="status">
            <span>{notice}</span>
          </div>
        )}

        {beneficiaries.length === 0 ? (
          <EmptyState
            title="No beneficiaries created yet"
            description="Add family members, landlords, or vendors to send automated payday transfers."
            actionLabel="Add First Beneficiary"
            onAction={openCreate}
          />
        ) : (
          <div className="grid-2">
            <div className="stack-sm">
              {beneficiaries.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className="card stack-xs"
                  style={{
                    textAlign: 'left',
                    borderColor: selectedId === b.id ? 'var(--ps-primary)' : 'var(--ps-border)',
                  }}
                  onClick={() => setSelectedId(b.id)}
                >
                  <div className="row-between">
                    <strong>{b.name}</strong>
                    <span className="mono text-sm">{b.account_number_masked}</span>
                  </div>
                  <div className="text-xs muted">
                    {b.bank_name} • {b.account_name}
                  </div>
                </button>
              ))}
            </div>

            <div className="card stack-md">
              {detail ? (
                <>
                  <div className="row-between">
                    <div>
                      <h2>{detail.name}</h2>
                      <div className="text-xs muted">
                        {detail.bank_name} • <span className="mono">{detail.account_number_masked}</span>
                      </div>
                    </div>
                    <div className="btn-row">
                      <button type="button" className="btn btn-secondary btn-sm" onClick={openEdit}>
                        Edit
                      </button>
                      <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={handleArchive}>
                        Archive
                      </button>
                    </div>
                  </div>

                  <div className="stack-xs text-sm">
                    <div className="row-between">
                      <span className="muted">Verified account name</span>
                      <strong>{detail.account_name}</strong>
                    </div>
                    <div className="row-between">
                      <span className="muted">Category</span>
                      <span>{detail.category || 'General'}</span>
                    </div>
                    <div className="row-between">
                      <span className="muted">Default narration</span>
                      <span>{detail.default_narration || '—'}</span>
                    </div>
                  </div>

                  <div className="card" style={{ background: 'var(--ps-surface-muted)' }}>
                    <div className="row-between">
                      <strong>Linked Split Rule</strong>
                      {detail.linked_rule ? (
                        <StatusBadge status={detail.linked_rule.status} />
                      ) : (
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigate('/split-rules')}>
                          Create Split Rule
                        </button>
                      )}
                    </div>
                    {detail.linked_rule && (
                      <div className="text-sm muted">
                        Priority #{detail.linked_rule.priority} — {detail.linked_rule.name}
                      </div>
                    )}
                  </div>

                  <div className="stack-xs">
                    <h3>Transfer History</h3>
                    {transfers.length === 0 ? (
                      <EmptyState
                        title="No beneficiary transfers yet"
                        description="External payouts dispatched to this beneficiary appear here with bank settlement status."
                      />
                    ) : (
                      <div className="stack-xs">
                        {transfers.map((tr) => (
                          <div key={tr.id} className="row-between text-sm" style={{ borderBottom: '1px solid var(--ps-border)', paddingBottom: '0.4rem' }}>
                            <div>
                              <div className="mono">{formatNairaFromKobo(tr.amount_kobo)}</div>
                              <div className="text-xs muted">{formatUtcDateTime(tr.created_at)}</div>
                            </div>
                            <StatusBadge status={tr.status} />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <EmptyState title="Select a beneficiary" description="Choose a beneficiary to view bank details and transfers." />
              )}
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          FRAME 3: Overlay - Add / Edit Beneficiary Bottom-Sheet & Desktop Modal
         ===================================================================== */}
      {modalOpen && (
        <div
          className="ps-create-wallet-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalOpen(false);
          }}
        >
          <div
            className="ps-create-wallet-card fade-in"
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-ben-sheet-title"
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

            <h2 id="add-ben-sheet-title" className="ps-create-wallet-title">
              {editTarget ? 'Edit Beneficiary' : 'Add Beneficiary'}
            </h2>

            <ApiAlert error={error} onRetry={handleResolve} onNavigate={navigate} />

            <form onSubmit={handleSave} className="ps-create-wallet-grid">
              {!editTarget ? (
                <>
                  <div className="kyc-field">
                    <label htmlFor="ben-bank">Bank Name *</label>
                    <select
                      id="ben-bank"
                      required
                      value={form.bank_code}
                      onChange={(e) => {
                        const selected = banks.find((bk) => bk.code === e.target.value);
                        lastResolvedKeyRef.current = '';
                        setForm({
                          ...form,
                          bank_code: e.target.value,
                          bank_name: selected?.name || e.target.value,
                        });
                      }}
                    >
                      <option value="">Select bank</option>
                      {banks.map((bk) => (
                        <option key={bk.code} value={bk.code}>
                          {bk.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="kyc-field">
                    <label htmlFor="ben-acct">Account Number (10 Digits)</label>
                    <div className="row-gap">
                      <input
                        id="ben-acct"
                        required
                        maxLength={10}
                        inputMode="numeric"
                        pattern="\d{10}"
                        value={form.account_number}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            account_number: e.target.value.replace(/\D/g, '').slice(0, 10),
                          })
                        }
                        placeholder="0123456789"
                      />
                      <button
                        type="button"
                        className="btn btn-secondary ps-desktop-ben-resolve-btn"
                        onClick={handleResolve}
                        disabled={resolving}
                      >
                        {resolving ? 'Resolving...' : 'Resolve'}
                      </button>
                    </div>

                    {resolving && (
                      <span className="text-xs muted" style={{ marginTop: '4px' }}>
                        Verifying account name...
                      </span>
                    )}

                    {form.account_name && (
                      <div className="ps-ben-verified-inline">
                        <span>{form.account_name}</span>
                        <span className="ps-ben-verified-check" aria-hidden="true">
                          &#10003;
                        </span>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="kyc-field">
                  <label htmlFor="ben-nickname">Beneficiary Name *</label>
                  <input
                    id="ben-nickname"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </div>
              )}

              <div className="kyc-field">
                <label htmlFor="ben-cat">Select Category</label>
                <select
                  id="ben-cat"
                  value={form.category || 'Emergency'}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                >
                  {BEN_CATEGORY_OPTIONS.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div className="kyc-field">
                <label htmlFor="ben-narration">Payment Narration (optional)</label>
                <input
                  id="ben-narration"
                  value={form.default_narration}
                  onChange={(e) => setForm({ ...form, default_narration: e.target.value })}
                  placeholder="e.g payment for rent"
                />
              </div>

              <div className="ps-create-wallet-actions">
                <button type="submit" className="ps-cw-btn-save" disabled={busy}>
                  {busy ? 'Saving...' : 'Save'}
                </button>
                <button
                  type="button"
                  className="ps-cw-btn-rule"
                  disabled={busy}
                  onClick={() => submitBeneficiary({ goToRules: true })}
                >
                  {busy ? 'Saving...' : 'Create Rule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =====================================================================
          FRAME 7: Overlay - Beneficiary Added Successfully Bottom-Sheet
         ===================================================================== */}
      {benCreatedSuccess && (
        <div
          className="ps-create-wallet-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setBenCreatedSuccess(false);
          }}
        >
          <div
            className="ps-create-wallet-card ps-wallet-success-sheet fade-in"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ben-created-success-title"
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

            <h2 id="ben-created-success-title" className="ps-wallet-success-title">
              Beneficiary Added Successfully
            </h2>
            <p className="ps-wallet-success-sub">
              Your beneficiary has been created successfully!
            </p>

            <div className="ps-create-wallet-actions">
              <button
                type="button"
                className="ps-cw-btn-save"
                onClick={() => setBenCreatedSuccess(false)}
              >
                Close
              </button>
              <button
                type="button"
                className="ps-cw-btn-rule"
                onClick={() => {
                  setBenCreatedSuccess(false);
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
