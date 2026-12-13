import { useCallback, useEffect, useMemo, useState } from 'react';
import { CreateNewWalletModal } from '../../components/DesignSystem';
import { ApiAlert, EmptyState, LoadingBlock, Modal, StatusBadge } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { walletsService } from '../../services/walletsService';
import {
  formatNairaFromKobo,
  formatPercentFromBps,
  formatUtcDateTime,
  koboStringToNairaInput,
  nairaInputToKoboString,
  parseKobo,
} from '../../utils/kobo';

const DEST_WALLET_THEMES = [
  {
    bg: 'linear-gradient(135deg, #EDFDF3 0%, #F7FEF9 100%)',
    border: '#D1FADF',
    iconBg: '#16A34A',
    accent: '#14532D',
  },
  {
    bg: 'linear-gradient(135deg, #FFF3EE 0%, #FFF9F6 100%)',
    border: '#FDE2D8',
    iconBg: '#F97316',
    accent: '#7C2D12',
  },
  {
    bg: 'linear-gradient(135deg, #F5EEFF 0%, #FAF7FF 100%)',
    border: '#E9D5FF',
    iconBg: '#9333EA',
    accent: '#581C87',
  },
  {
    bg: 'linear-gradient(135deg, #EBF6FE 0%, #F5FAFF 100%)',
    border: '#D1E9FF',
    iconBg: '#2B9AF3',
    accent: '#0F324A',
  },
];

function formatCreatedShortDate(isoStr) {
  if (!isoStr) return 'Dec 23 2026';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return 'Dec 23 2026';
  return d
    .toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
    .replace(',', '');
}

function formatActivityDate(isoStr) {
  if (!isoStr) return '—';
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

export function WalletsPage({ navigate }) {
  const { user } = useAuth();
  const [wallets, setWallets] = useState([]);
  const [activeWalletId, setActiveWalletId] = useState(null); // null = overview grid, string = Wallet Detail view
  const [detail, setDetail] = useState(null);
  const [allActivity, setAllActivity] = useState([]);
  const [walletActivity, setWalletActivity] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  // Table search, direction filter & pagination
  const [searchQuery, setSearchQuery] = useState('');
  const [flowFilter, setFlowFilter] = useState('ALL'); // 'ALL' | 'IN' | 'OUT'
  const [selectedRows, setSelectedRows] = useState({});
  const [page, setPage] = useState(1);

  // Modals: Create/Edit Wallet, Move to Salary
  const [createOpen, setCreateOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [form, setForm] = useState({ name: '', category: 'Savings', target_naira: '', description: '' });
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveNaira, setMoveNaira] = useState('');

  const loadWallets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await walletsService.list();
      const items = res.items || [];
      setWallets(items);
      if (items.length === 0) {
        setActiveWalletId(null);
        setDetail(null);
        setAllActivity([]);
        setWalletActivity([]);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadOverviewActivity = useCallback(async (walletList) => {
    if (!walletList || walletList.length === 0) {
      setAllActivity([]);
      return;
    }
    try {
      const results = await Promise.all(
        walletList.map((w) =>
          walletsService
            .getActivity(w.id, 1, 20)
            .then((res) =>
              (res.items || []).map((item) => ({
                ...item,
                _walletName: w.name,
                _walletCategory: w.category || 'Savings',
              }))
            )
            .catch(() => [])
        )
      );
      const merged = results
        .flat()
        .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
      setAllActivity(merged);
    } catch (err) {
      setError(err);
    }
  }, []);

  const loadSingleWalletDetail = useCallback(async (walletId) => {
    if (!walletId) return;
    try {
      const [d, act] = await Promise.all([
        walletsService.get(walletId),
        walletsService.getActivity(walletId, 1, 50),
      ]);
      setDetail(d);
      setWalletActivity(
        (act.items || []).map((item) => ({
          ...item,
          _walletName: d.name,
          _walletCategory: d.category || 'Savings',
        }))
      );
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    loadWallets();
  }, [loadWallets]);

  useEffect(() => {
    if (wallets.length > 0 && !activeWalletId) {
      loadOverviewActivity(wallets);
    }
  }, [wallets, activeWalletId, loadOverviewActivity]);

  useEffect(() => {
    if (activeWalletId) {
      setSearchQuery('');
      setFlowFilter('ALL');
      setSelectedRows({});
      setPage(1);
      loadSingleWalletDetail(activeWalletId);
    }
  }, [activeWalletId, loadSingleWalletDetail]);

  const openCreate = () => {
    setEditMode(false);
    setForm({ name: '', category: 'Savings', target_naira: '', description: '' });
    setCreateOpen(true);
  };

  const openEdit = () => {
    if (!detail) return;
    setEditMode(true);
    let savedColor = 'green';
    try {
      const map = JSON.parse(localStorage.getItem('paysplit_wallet_colors') || '{}');
      if (map[detail.id]) savedColor = map[detail.id];
    } catch {
      // ignore storage read errors
    }
    setForm({
      name: detail.name || '',
      category: detail.category || 'Savings',
      target_naira: detail.target_amount_kobo ? koboStringToNairaInput(detail.target_amount_kobo) : '',
      no_target: !detail.target_amount_kobo,
      accent_color: savedColor,
    });
    setCreateOpen(true);
  };

  const handleSaveWallet = async (walletPayload, { goToRules = false } = {}) => {
    setError(null);
    setBusy(true);
    try {
      const apiBody = {
        name: walletPayload.name,
        category: walletPayload.category,
        target_amount_kobo: walletPayload.target_amount_kobo,
      };
      let targetId = detail?.id;
      if (editMode && detail) {
        await walletsService.update(detail.id, apiBody);
        setNotice('Wallet updated.');
      } else {
        const created = await walletsService.create(apiBody);
        targetId = created.id;
        setNotice('Savings wallet created.');
      }
      if (targetId && walletPayload.accent_color) {
        try {
          const existing = JSON.parse(localStorage.getItem('paysplit_wallet_colors') || '{}');
          existing[targetId] = walletPayload.accent_color;
          localStorage.setItem('paysplit_wallet_colors', JSON.stringify(existing));
        } catch {
          // ignore storage quota errors
        }
      }
      setCreateOpen(false);
      if (goToRules) {
        navigate('/split-rules');
        return;
      }
      await loadWallets();
      if (activeWalletId) await loadSingleWalletDetail(activeWalletId);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveWallet = async () => {
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      await walletsService.archive(detail.id);
      setNotice(`Wallet "${detail.name}" archived.`);
      setActiveWalletId(null);
      setDetail(null);
      await loadWallets();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleMoveToSalary = async (e) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      const kobo = nairaInputToKoboString(moveNaira);
      await walletsService.moveToSalary(detail.id, kobo);
      setMoveOpen(false);
      setMoveNaira('');
      setNotice('Funds moved back to Salary Clearing pool (ready for Manual Run Now).');
      await Promise.all([loadWallets(), loadSingleWalletDetail(detail.id)]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const activeSourceActivity = activeWalletId ? walletActivity : allActivity;

  const filteredActivity = useMemo(() => {
    return activeSourceActivity.filter((item) => {
      const isCredit = item.direction === 'CREDIT';
      if (flowFilter === 'IN' && !isCredit) return false;
      if (flowFilter === 'OUT' && isCredit) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${item.reference || ''} ${item._walletName || ''} ${item.description || ''} ${item._walletCategory || ''}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  }, [activeSourceActivity, flowFilter, searchQuery]);

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filteredActivity.length / pageSize));
  const pagedActivity = filteredActivity.slice((page - 1) * pageSize, page * pageSize);

  const allChecked =
    pagedActivity.length > 0 && pagedActivity.every((it) => Boolean(selectedRows[it.id]));

  const toggleAllRows = () => {
    if (allChecked) {
      setSelectedRows({});
    } else {
      const next = {};
      pagedActivity.forEach((it) => {
        next[it.id] = true;
      });
      setSelectedRows(next);
    }
  };

  if (loading) return <LoadingBlock label="Loading destinations..." />;

  const activeWalletSummary = activeWalletId
    ? detail || wallets.find((w) => w.id === activeWalletId)
    : null;

  return (
    <div className="ps-page-shell">
      {/* Page Title & 2- or 3-level Breadcrumb */}
      <div className="ps-page-top">
        <div>
          <h1 className="ps-page-title">Destinations</h1>
          <nav className="ps-breadcrumb" aria-label="Breadcrumb">
            <button type="button" onClick={() => navigate('/dashboard')}>
              Dashboard
            </button>
            <span>/</span>
            {activeWalletSummary ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setActiveWalletId(null);
                    setDetail(null);
                  }}
                >
                  Destinations
                </button>
                <span>/</span>
                <span>{activeWalletSummary.name}</span>
              </>
            ) : (
              <span>Destinations</span>
            )}
          </nav>
        </div>
      </div>

      <ApiAlert error={error} onRetry={loadWallets} onNavigate={navigate} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      {/* VIEW A: Single Wallet Detail View (Matches Figma Screenshot 154023) */}
      {activeWalletSummary ? (
        <div className="ps-dest-container">
          {/* Top Bar: <- Wallet Name | Edit Wallet + Move */}
          <div className="ps-wd-header">
            <div className="ps-wd-title-row">
              <button
                type="button"
                className="ps-wd-back-btn"
                aria-label="Back to Destinations"
                onClick={() => {
                  setActiveWalletId(null);
                  setDetail(null);
                }}
              >
                &larr;
              </button>
              <h2 className="ps-wd-title">{activeWalletSummary.name}</h2>
            </div>

            <div className="ps-wd-actions">
              <button type="button" className="ps-wd-edit-btn" onClick={openEdit}>
                <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M13.5 3.5a2.1 2.1 0 0 1 3 3L7 16l-4 1 1-4 9.5-9.5Z"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>Edit Wallet</span>
              </button>

              <button
                type="button"
                className="ps-hero-btn-primary"
                disabled={
                  user?.kyc_status !== 'APPROVED' ||
                  (detail?.available_balance_kobo || activeWalletSummary.balance_kobo || '0') === '0'
                }
                onClick={() => setMoveOpen(true)}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
                  <path
                    d="M12 8v8M13.8 9.8c0-.9-.8-1.5-1.8-1.5s-1.8.6-1.8 1.5c0 .9.8 1.3 1.8 1.6 1 .3 1.8.7 1.8 1.7 0 .9-.8 1.5-1.8 1.5s-1.8-.6-1.8-1.5"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                </svg>
                <span>Move</span>
              </button>
            </div>
          </div>

          {/* 4-Column Metric Strip */}
          {(() => {
            const availKobo = detail?.available_balance_kobo ?? activeWalletSummary.balance_kobo ?? '0';
            const allocKobo = detail?.total_allocated_kobo ?? availKobo;
            const movedKobo = detail?.total_moved_back_kobo ?? '0';
            const targetKobo = detail?.target_amount_kobo ?? activeWalletSummary.target_amount_kobo;
            const balNum = parseKobo(availKobo);
            const tgtNum = parseKobo(targetKobo || '0');
            let pctNum = 0;
            if (detail?.progress_bps !== null && detail?.progress_bps !== undefined) {
              pctNum = Math.min(100, Math.max(0, Math.round(Number(detail.progress_bps) / 100)));
            } else if (tgtNum > 0n) {
              pctNum = Math.min(100, Math.max(0, Number((balNum * 100n) / tgtNum)));
            }

            return (
              <section className="ps-wd-kpi-grid" aria-label="Wallet summary metrics">
                <div className="ps-wd-kpi-card">
                  <div className="ps-kpi-card-top">
                    <span>Available Balance</span>
                    <span className="ps-kpi-chevron">&rsaquo;</span>
                  </div>
                  <div className="ps-wd-kpi-val">{formatNairaFromKobo(availKobo)}</div>
                  <div className="ps-wd-kpi-sub">Available in wallet</div>
                </div>

                <div className="ps-wd-kpi-card">
                  <div className="ps-kpi-card-top">
                    <span>Total Allocated</span>
                    <span className="ps-kpi-chevron">&rsaquo;</span>
                  </div>
                  <div className="ps-wd-kpi-val">{formatNairaFromKobo(allocKobo)}</div>
                  <div className="ps-wd-kpi-sub">Cumulative salary split</div>
                </div>

                <div className="ps-wd-kpi-card">
                  <div className="ps-kpi-card-top">
                    <span>Total Moved back</span>
                    <span className="ps-kpi-chevron">&rsaquo;</span>
                  </div>
                  <div className="ps-wd-kpi-val">{formatNairaFromKobo(movedKobo)}</div>
                  <div className="ps-wd-kpi-sub">Transferred to main salary</div>
                </div>

                <div className="ps-wd-kpi-card">
                  <div className="ps-kpi-card-top">
                    <span>Goal Progress Target</span>
                  </div>
                  <div className="ps-dest-progress-block" style={{ marginTop: '6px' }}>
                    <div className="ps-dest-progress-meta">
                      <span className="muted">
                        Target:{' '}
                        <strong style={{ color: '#0B121E' }}>
                          {targetKobo ? formatNairaFromKobo(targetKobo) : 'No target'}
                        </strong>
                      </span>
                      <strong style={{ color: '#0B121E' }}>{pctNum}%</strong>
                    </div>
                    <div
                      className="ps-dest-slider-track"
                      role="progressbar"
                      aria-valuenow={pctNum}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="ps-dest-slider-fill"
                        style={{ width: `${Math.max(6, pctNum)}%` }}
                      />
                      <span
                        className="ps-dest-slider-knob"
                        style={{ left: `calc(${Math.min(96, Math.max(4, pctNum))}% - 11px)` }}
                      />
                    </div>
                  </div>
                </div>
              </section>
            );
          })()}

          {/* Linked Rule Section */}
          <div className="stack-xs">
            <h3 className="ps-wd-section-label">Linked Rule</h3>
            <div className="ps-wd-rule-bar">
              <div>
                <div className="ps-wd-rule-caption">Allocation Method/Value</div>
                <strong className="ps-wd-rule-value">
                  {detail?.linked_rule
                    ? detail.linked_rule.allocation_type === 'PERCENTAGE'
                      ? formatPercentFromBps(detail.linked_rule.percentage_bps || 0)
                      : formatNairaFromKobo(detail.linked_rule.fixed_amount_kobo || '0')
                    : 'No rule configured'}
                </strong>
              </div>

              <div className="ps-wd-rule-right">
                <span className="muted text-xs">
                  {detail?.linked_rule
                    ? `Priority #${detail.linked_rule.priority} • ${detail.linked_rule.name}`
                    : `Last Modified: ${formatCreatedShortDate(activeWalletSummary.created_at)}`}
                </span>
                <button
                  type="button"
                  className="ps-wd-reconfig-btn"
                  onClick={() => navigate('/split-rules')}
                >
                  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path
                      d="M4 10a6 6 0 0 1 10.2-4.2L16 7.5M16 4v3.5h-3.5M16 10a6 6 0 0 1-10.2 4.2L4 12.5M4 16v-3.5h3.5"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>Reconfigure Rule</span>
                </button>
              </div>
            </div>
          </div>

          {/* Wallet Transaction History Table */}
          <section className="ps-panel" aria-label="Wallet Transaction History">
            <div className="ps-panel-head" style={{ flexWrap: 'wrap', gap: '12px' }}>
              <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.05rem' }}>
                Wallet Transaction History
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
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>

                <div className="ps-filter-pills" role="tablist" aria-label="Filter wallet transactions">
                  {[
                    ['ALL', 'All'],
                    ['IN', 'Allocated'],
                    ['OUT', 'Moved'],
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={flowFilter === id}
                      className={`ps-filter-pill${flowFilter === id ? ' active' : ''}`}
                      onClick={() => {
                        setFlowFilter(id);
                        setPage(1);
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
                title="No transactions for this wallet yet"
                description="Salary partition allocations into this wallet and moves back to salary clearing appear here."
              />
            ) : (
              <div className="desktop-table-wrap">
                <table className="ps-figma-table">
                  <thead>
                    <tr>
                      <th style={{ width: 36 }}>
                        <input
                          type="checkbox"
                          aria-label="Select all transactions"
                          checked={allChecked}
                          onChange={toggleAllRows}
                        />
                      </th>
                      <th>Reference</th>
                      <th>Destination</th>
                      <th>Category</th>
                      <th>Date</th>
                      <th>Status</th>
                      <th>Amount</th>
                      <th style={{ width: 32 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {pagedActivity.map((item) => {
                      const isCredit = item.direction === 'CREDIT';
                      const refCode =
                        item.reference || `PAY-${String(item.id).slice(0, 8).toUpperCase()}`;
                      const destName = isCredit
                        ? `${activeWalletSummary.name} Wallet`
                        : 'Split from Salary';
                      return (
                        <tr key={item.id}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Select ${refCode}`}
                              checked={Boolean(selectedRows[item.id])}
                              onChange={(e) =>
                                setSelectedRows((prev) => ({
                                  ...prev,
                                  [item.id]: e.target.checked,
                                }))
                              }
                            />
                          </td>
                          <td className="mono" style={{ fontSize: '0.8rem', color: '#111827' }}>
                            {refCode}
                          </td>
                          <td>
                            <div className="ps-row-dest">
                              <span
                                className={`ps-tx-badge-icon ${isCredit ? 'wallet' : 'salary'}`}
                                aria-hidden="true"
                              >
                                <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                                  <circle cx="10" cy="10" r="6" stroke="currentColor" strokeWidth="1.7" />
                                  <path d="M10 7v6M7 10h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                                </svg>
                              </span>
                              <span style={{ color: '#111827', fontWeight: 500 }}>{destName}</span>
                            </div>
                          </td>
                          <td>
                            <span className="ps-cat-badge">
                              {isCredit ? activeWalletSummary.category || 'Savings' : 'Salary'}
                            </span>
                          </td>
                          <td className="muted">{formatActivityDate(item.created_at)}</td>
                          <td>
                            <span className="ps-status-pill success">Success</span>
                          </td>
                          <td>
                            <strong className={isCredit ? 'ps-tx-amt-wallet' : 'ps-tx-amt-salary'}>
                              {isCredit ? '-' : ''}
                              {formatNairaFromKobo(item.amount_kobo)}
                            </strong>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <button
                              type="button"
                              className="ps-row-arrow"
                              aria-label="View transaction"
                              onClick={() => navigate('/transactions')}
                            >
                              &rsaquo;
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="ps-table-footer" style={{ flexWrap: 'wrap', gap: '12px' }}>
              <span className="muted text-xs">
                Showing {pagedActivity.length} of {filteredActivity.length.toLocaleString()} activity entries
              </span>

              <div className="ps-pagination" role="navigation" aria-label="Pagination">
                <button
                  type="button"
                  className="ps-page-btn"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                >
                  &lsaquo;
                </button>
                {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => i + 1).map((num) => (
                  <button
                    key={num}
                    type="button"
                    className={`ps-page-btn${page === num ? ' active' : ''}`}
                    onClick={() => setPage(num)}
                  >
                    {num}
                  </button>
                ))}
                <button
                  type="button"
                  className="ps-page-btn"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  aria-label="Next page"
                >
                  &rsaquo;
                </button>
              </div>
            </div>
          </section>
        </div>
      ) : (
        /* VIEW B: Destinations Overview Grid (Wallets | Beneficiary) */
        <div className="ps-dest-container">
          <div className="ps-dest-toolbar">
            <div className="ps-filter-pills" role="tablist" aria-label="Destination type">
              <button
                type="button"
                role="tab"
                aria-selected="true"
                className="ps-filter-pill active"
              >
                Wallets
              </button>
              <button
                type="button"
                role="tab"
                aria-selected="false"
                className="ps-filter-pill"
                onClick={() => navigate('/beneficiaries')}
              >
                Beneficiary
              </button>
            </div>

            <button type="button" className="ps-hero-btn-primary" onClick={openCreate}>
              <span>+ Create Wallet</span>
            </button>
          </div>

          {wallets.length === 0 ? (
            <div className="ps-panel">
              <EmptyState
                title="No wallets created yet"
                description="Create internal goal wallets like Dec Trip Fund, Emergency Buffer, or Wealth Pocket to receive automated salary allocations."
                actionLabel="Create First Wallet"
                onAction={openCreate}
              />
            </div>
          ) : (
            <section className="ps-dest-cards-grid" aria-label="Goal wallets">
              {wallets.map((w, idx) => {
                const theme = DEST_WALLET_THEMES[idx % DEST_WALLET_THEMES.length];
                const balKobo = parseKobo(w.balance_kobo || '0');
                const tgtKobo = parseKobo(w.target_amount_kobo || '0');
                let pctNum = 0;
                if (w.progress_bps !== null && w.progress_bps !== undefined) {
                  pctNum = Math.min(100, Math.max(0, Math.round(Number(w.progress_bps) / 100)));
                } else if (tgtKobo > 0n) {
                  pctNum = Math.min(100, Math.max(0, Number((balKobo * 100n) / tgtKobo)));
                }

                return (
                  <article
                    key={w.id}
                    className="ps-dest-wallet-card"
                    style={{ background: theme.bg, borderColor: theme.border }}
                  >
                    <div className="ps-dest-card-head">
                      <div className="ps-dest-card-title-group">
                        <span
                          className="ps-dest-card-icon"
                          style={{ background: theme.iconBg }}
                          aria-hidden="true"
                        >
                          <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                            <rect x="2.5" y="4.5" width="15" height="11" rx="2" stroke="#FFFFFF" strokeWidth="1.7" />
                            <circle cx="13.5" cy="10" r="1.4" fill="#FFFFFF" />
                          </svg>
                        </span>
                        <div>
                          <h2 className="ps-dest-card-name" style={{ color: '#0B121E' }}>
                            {w.name}
                          </h2>
                          <span className="ps-dest-card-cat">{w.category || 'Savings'}</span>
                        </div>
                      </div>

                      <strong className="ps-dest-card-bal">
                        {formatNairaFromKobo(w.balance_kobo || '0')}
                      </strong>
                    </div>

                    <div className="ps-dest-progress-block">
                      <div className="ps-dest-progress-meta">
                        <span className="muted">
                          Target:{' '}
                          <strong style={{ color: '#0B121E' }}>
                            {w.target_amount_kobo
                              ? formatNairaFromKobo(w.target_amount_kobo)
                              : 'No target'}
                          </strong>
                        </span>
                        <strong style={{ color: '#0B121E' }}>{pctNum}%</strong>
                      </div>

                      <div
                        className="ps-dest-slider-track"
                        role="progressbar"
                        aria-valuenow={pctNum}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <div
                          className="ps-dest-slider-fill"
                          style={{ width: `${Math.max(6, pctNum)}%` }}
                        />
                        <span
                          className="ps-dest-slider-knob"
                          style={{ left: `calc(${Math.min(96, Math.max(4, pctNum))}% - 11px)` }}
                        />
                      </div>
                    </div>

                    <div className="ps-dest-card-foot">
                      <span className="muted text-xs">
                        Created: {formatCreatedShortDate(w.created_at)}
                      </span>
                      <button
                        type="button"
                        className="ps-dest-view-link"
                        onClick={() => setActiveWalletId(w.id)}
                      >
                        <span>View wallet</span>
                        <span aria-hidden="true">&rarr;</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </section>
          )}

          {/* All Wallet Activity Ledger Table */}
          <section className="ps-panel" aria-label="All Wallet Activity">
            <div className="ps-panel-head" style={{ flexWrap: 'wrap', gap: '12px' }}>
              <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.05rem' }}>
                All Wallet Activity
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
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>

                <div className="ps-filter-pills" role="tablist" aria-label="Filter wallet activity">
                  {[
                    ['ALL', 'All'],
                    ['IN', 'Money in'],
                    ['OUT', 'Money out'],
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={flowFilter === id}
                      className={`ps-filter-pill${flowFilter === id ? ' active' : ''}`}
                      onClick={() => {
                        setFlowFilter(id);
                        setPage(1);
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
                title="No wallet activity yet"
                description="Allocations into your goal wallets and returns back to salary clearing will appear here."
              />
            ) : (
              <div className="desktop-table-wrap">
                <table className="ps-figma-table">
                  <thead>
                    <tr>
                      <th style={{ width: 36 }}>
                        <input
                          type="checkbox"
                          aria-label="Select all wallet activity"
                          checked={allChecked}
                          onChange={toggleAllRows}
                        />
                      </th>
                      <th>Reference</th>
                      <th>Destination</th>
                      <th>Category</th>
                      <th>Date</th>
                      <th>Status</th>
                      <th>Amount</th>
                      <th style={{ width: 32 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {pagedActivity.map((item) => {
                      const isCredit = item.direction === 'CREDIT';
                      const refCode =
                        item.reference || `PAY-${String(item.id).slice(0, 8).toUpperCase()}`;
                      const destName = isCredit
                        ? item._walletName || item.description || 'Goal Wallet'
                        : item.description || 'Split from Salary';
                      return (
                        <tr key={item.id}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Select ${refCode}`}
                              checked={Boolean(selectedRows[item.id])}
                              onChange={(e) =>
                                setSelectedRows((prev) => ({
                                  ...prev,
                                  [item.id]: e.target.checked,
                                }))
                              }
                            />
                          </td>
                          <td className="mono" style={{ fontSize: '0.8rem', color: '#111827' }}>
                            {refCode}
                          </td>
                          <td>
                            <div className="ps-row-dest">
                              <span
                                className={`ps-tx-badge-icon ${isCredit ? 'wallet' : 'salary'}`}
                                aria-hidden="true"
                              >
                                <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                                  <circle cx="10" cy="10" r="6" stroke="currentColor" strokeWidth="1.7" />
                                  <path d="M10 7v6M7 10h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                                </svg>
                              </span>
                              <span style={{ color: '#111827', fontWeight: 500 }}>{destName}</span>
                            </div>
                          </td>
                          <td>
                            <span className="ps-cat-badge">
                              {isCredit ? item._walletCategory || 'Savings' : 'Salary'}
                            </span>
                          </td>
                          <td className="muted">{formatActivityDate(item.created_at)}</td>
                          <td>
                            <span className="ps-status-pill success">Success</span>
                          </td>
                          <td>
                            <strong className={isCredit ? 'ps-tx-amt-wallet' : 'ps-tx-amt-salary'}>
                              {isCredit ? '-' : ''}
                              {formatNairaFromKobo(item.amount_kobo)}
                            </strong>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <button
                              type="button"
                              className="ps-row-arrow"
                              aria-label="View transactions"
                              onClick={() => navigate('/transactions')}
                            >
                              &rsaquo;
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="ps-table-footer" style={{ flexWrap: 'wrap', gap: '12px' }}>
              <span className="muted text-xs">
                Showing {pagedActivity.length} of {filteredActivity.length.toLocaleString()} activity entries
              </span>

              <div className="ps-pagination" role="navigation" aria-label="Pagination">
                <button
                  type="button"
                  className="ps-page-btn"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                >
                  &lsaquo;
                </button>
                {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => i + 1).map((num) => (
                  <button
                    key={num}
                    type="button"
                    className={`ps-page-btn${page === num ? ' active' : ''}`}
                    onClick={() => setPage(num)}
                  >
                    {num}
                  </button>
                ))}
                <button
                  type="button"
                  className="ps-page-btn"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  aria-label="Next page"
                >
                  &rsaquo;
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Figma Create New Wallet / Edit Wallet Modal */}
      <CreateNewWalletModal
        open={createOpen}
        editMode={editMode}
        initialValues={editMode ? form : null}
        busy={busy}
        onClose={() => setCreateOpen(false)}
        onSubmitWallet={handleSaveWallet}
      />

      {/* Move to Salary Clearing Modal */}
      <Modal open={moveOpen} title="Move Funds to Salary Clearing" onClose={() => setMoveOpen(false)}>
        <form onSubmit={handleMoveToSalary} className="stack-md">
          <p className="muted text-sm">
            This creates an unlinked return pool in Salary Clearing without mutating historical salary payments (Policy B).
          </p>
          <div>
            <label htmlFor="move-naira">Amount (NGN)</label>
            <input
              id="move-naira"
              required
              value={moveNaira}
              onChange={(e) => setMoveNaira(e.target.value)}
              placeholder="10000.00"
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Moving...' : 'Confirm Move to Salary'}
          </button>
        </form>
      </Modal>
    </div>
  );
}
