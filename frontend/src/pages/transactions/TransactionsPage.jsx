import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiAlert,
  EmptyState,
  LoadingBlock,
  Modal,
  StatusBadge,
  UncertainTransferNotice,
} from '../../components/States';
import { transactionsService } from '../../services/transactionsService';
import { formatNairaFromKobo, formatUtcDateTime } from '../../utils/kobo';

function formatReceiptTimestamp(isoStr) {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return formatUtcDateTime(isoStr);
  const datePart = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const timePart = d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return `${datePart} at ${timePart}`;
}

function formatFigmaTxDate(isoStr) {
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

function classifyRowMeta(it) {
  const rawType = (it.type || '').toUpperCase();
  const isSalaryCredit =
    rawType.includes('SALARY') ||
    rawType.includes('CREDIT_CLASSIFIED') ||
    rawType.includes('UNCLASSIFIED_CREDIT') ||
    it.direction === 'CREDIT';
  const isBeneficiary =
    rawType.includes('PAYOUT') ||
    rawType.includes('BENEFICIARY');

  if (isSalaryCredit && !isBeneficiary && !rawType.includes('WALLET_ALLOCATION')) {
    return {
      group: 'ALL',
      variant: 'salary',
      category: 'Salary',
      prefix: '',
      amountClass: 'ps-tx-amt-salary',
    };
  }
  if (isBeneficiary) {
    return {
      group: 'BENEFICIARY',
      variant: 'beneficiary',
      category: it.category || 'Beneficiary',
      prefix: '-',
      amountClass: 'ps-tx-amt-ben',
    };
  }
  return {
    group: 'WALLET',
    variant: 'wallet',
    category: it.category || 'Savings',
    prefix: '-',
    amountClass: 'ps-tx-amt-wallet',
  };
}

function mapStatusLabel(status) {
  const s = (status || '').toUpperCase();
  if (s === 'SUCCESSFUL' || s === 'COMPLETED' || s === 'SETTLED') return { label: 'Success', tone: 'success' };
  if (s === 'PENDING' || s === 'UNCERTAIN' || s === 'HELD_UNCLASSIFIED') return { label: 'Pending', tone: 'pending' };
  if (s === 'REVERSED' || s === 'PARTIALLY_REVERSED') return { label: 'Reversed', tone: 'pending' };
  if (s === 'FAILED') return { label: 'Failed', tone: 'failed' };
  return { label: status || 'Success', tone: 'success' };
}

function formatMobileHistoryDate(isoStr) {
  if (!isoStr) return 'Jan 21, 2025';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function getMonthHeading(isoStr) {
  if (!isoStr) return 'Recent';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return 'Recent';
  return d.toLocaleDateString('en-US', { month: 'long' });
}

function getMobileHistoryBadge(it, idx) {
  const rawType = String(it.type || '').toUpperCase();
  const desc = String(it.description || it.wallet_name || '').toLowerCase();
  if (rawType.includes('WALLET_ALLOCATION') || desc === 'savings' || idx % 4 === 3) {
    return 'cycle-rose';
  }
  if (desc.includes('emergency') || rawType.includes('PAYOUT') || rawType.includes('BENEFICIARY') || idx % 4 === 2) {
    return 'plane-dark';
  }
  return 'plane-green';
}

function PaperPlaneIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}

function CycleRefreshIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#EF4444" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );
}

function EmptyHistoryIllustration() {
  return (
    <svg width="112" height="68" viewBox="0 0 112 68" fill="none" aria-hidden="true">
      {/* Top faint card */}
      <rect x="44" y="4" width="60" height="16" rx="3" fill="#F8FAFC" stroke="#E2E8F0" strokeWidth="1" />
      <circle cx="52" cy="12" r="3" fill="#334155" />
      <rect x="60" y="9.5" width="34" height="2" rx="1" fill="#E2E8F0" />
      <rect x="60" y="13.5" width="24" height="2" rx="1" fill="#E2E8F0" />

      {/* Middle active card */}
      <rect x="8" y="25" width="62" height="18" rx="3" fill="#F1F5F9" stroke="#64748B" strokeWidth="1.1" />
      <circle cx="17" cy="34" r="3.2" fill="#1E293B" />
      <rect x="25" y="31" width="36" height="2.4" rx="1.2" fill="#334155" />
      <rect x="25" y="35.5" width="26" height="2.2" rx="1.1" fill="#64748B" />

      {/* Bottom faint card */}
      <rect x="44" y="48" width="60" height="16" rx="3" fill="#F8FAFC" stroke="#E2E8F0" strokeWidth="1" />
      <circle cx="52" cy="56" r="3" fill="#334155" />
      <rect x="60" y="53.5" width="34" height="2" rx="1" fill="#E2E8F0" />
      <rect x="60" y="57.5" width="24" height="2" rx="1" fill="#E2E8F0" />
    </svg>
  );
}

export function TransactionsPage({ navigate }) {
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [tabFilter, setTabFilter] = useState('ALL'); // 'ALL' | 'WALLET' | 'BENEFICIARY'
  const [selectedIds, setSelectedIds] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  // Detail & Receipt modals
  const [detail, setDetail] = useState(null);
  const [receipt, setReceipt] = useState(null);

  // Statement modal
  const [stmtOpen, setStmtOpen] = useState(false);
  const [stmtForm, setStmtForm] = useState({
    format: 'csv',
    preset: 'last_30_days',
    from_date: '',
    to_date: '',
  });

  const loadFeed = useCallback(
    async (targetPage = page, queryText = searchQuery) => {
      setLoading(true);
      setError(null);
      try {
        const res = await transactionsService.list({
          q: queryText.trim() || undefined,
          page: targetPage,
          page_size: 10,
        });
        setItems(res.items || []);
        setTotalPages(Math.max(1, res.total_pages || 1));
        setTotalItems(res.total_items ?? (res.items || []).length);
      } catch (err) {
        setError(err);
      } finally {
        setLoading(false);
      }
    },
    [page, searchQuery]
  );

  useEffect(() => {
    loadFeed(page, searchQuery);
  }, [page, loadFeed]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setPage(1);
    loadFeed(1, searchQuery);
  };

  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      const meta = classifyRowMeta(it);
      if (tabFilter === 'WALLET' && meta.group !== 'WALLET') return false;
      if (tabFilter === 'BENEFICIARY' && meta.group !== 'BENEFICIARY') return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${it.reference || ''} ${it.description || ''} ${it.wallet_name || ''} ${it.type || ''}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  }, [items, tabFilter, searchQuery]);

  const allChecked =
    filteredItems.length > 0 && filteredItems.every((it) => Boolean(selectedIds[it.id]));

  const toggleAll = () => {
    if (allChecked) {
      setSelectedIds({});
    } else {
      const next = {};
      filteredItems.forEach((it) => {
        next[it.id] = true;
      });
      setSelectedIds(next);
    }
  };

  const openDetail = async (txId, rowItem = null) => {
    setBusy(true);
    setError(null);
    try {
      const res = await transactionsService.get(txId);
      setDetail({ ...res, _row: rowItem });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const openReceipt = async (txId) => {
    setBusy(true);
    setError(null);
    try {
      const res = await transactionsService.getReceipt(txId);
      setReceipt(res);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      const filename = await transactionsService.exportStatement({
        format: stmtForm.format,
        preset: stmtForm.preset,
        from_date: stmtForm.preset === 'custom' ? stmtForm.from_date : undefined,
        to_date: stmtForm.preset === 'custom' ? stmtForm.to_date : undefined,
      });
      setStmtOpen(false);
      setNotice(`Statement downloaded (${filename}).`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const mobileGroupedItems = useMemo(() => {
    const order = [];
    const map = new Map();
    filteredItems.forEach((it, idx) => {
      const month = getMonthHeading(it.created_at);
      if (!map.has(month)) {
        map.set(month, []);
        order.push(month);
      }
      map.get(month).push({ item: it, idx });
    });
    return order.map((month) => ({ month, rows: map.get(month) }));
  }, [filteredItems]);

  const pageNumbers = useMemo(() => {
    const pages = [];
    const maxVisible = Math.min(totalPages, 5);
    for (let i = 1; i <= maxVisible; i += 1) pages.push(i);
    return pages;
  }, [totalPages]);

  return (
    <div className="ps-page-shell ps-history-shell">
      {/* Mobile-Only Figma History View (<= 480px, Screenshot 152053) */}
      <div className="ps-mobile-history-view">
        <div className="ps-mobile-history-top">
          <form onSubmit={handleSearchSubmit} className="ps-mobile-history-search">
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle cx="9" cy="9" r="6" stroke="#94A3B8" strokeWidth="1.7" />
              <path d="m13.5 13.5 3.5 3.5" stroke="#94A3B8" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              placeholder="Search"
              aria-label="Search history"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </form>

          <div className="ps-mobile-history-controls">
            <div className="ps-mobile-history-tabs" role="tablist" aria-label="Filter history">
              {[
                { id: 'ALL', label: 'All' },
                { id: 'WALLET', label: 'Wallets' },
                { id: 'BENEFICIARY', label: 'Transfer' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tabFilter === t.id}
                  className={`ps-mobile-history-tab${tabFilter === t.id ? ' active' : ''}`}
                  onClick={() => setTabFilter(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="ps-mobile-history-export"
              onClick={() => setStmtOpen(true)}
            >
              <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M10 3v9m0-9-3.5 3.5M10 3l3.5 3.5M4 13v2.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V13"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>Export</span>
            </button>
          </div>
        </div>

        <div className="ps-mobile-history-body">
          {loading ? (
            <LoadingBlock label="Loading history..." />
          ) : mobileGroupedItems.length === 0 ? (
            <div className="ps-mobile-history-empty" role="status">
              <EmptyHistoryIllustration />
              <p>No Transaction Yet</p>
            </div>
          ) : (
            mobileGroupedItems.map((group) => (
              <section key={group.month} className="ps-mobile-history-group">
                <div className="ps-mobile-history-month-row">
                  <h2>{group.month}</h2>
                  <span className="ps-mobile-history-month-line" aria-hidden="true" />
                </div>

                <div className="ps-mobile-history-list">
                  {group.rows.map(({ item: it, idx }) => {
                    const meta = classifyRowMeta(it);
                    const st = mapStatusLabel(it.status);
                    const badgeKind = getMobileHistoryBadge(it, idx);
                    const titleText = it.description || it.wallet_name || it.type || 'Primary Spend Account';
                    const isRedAmount = badgeKind !== 'cycle-rose' && idx % 2 === 0;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        className="ps-mobile-history-row"
                        onClick={() => openDetail(it.id, it)}
                      >
                        <span className={`ps-mobile-history-icon ${badgeKind}`} aria-hidden="true">
                          {badgeKind === 'cycle-rose' ? <CycleRefreshIcon /> : <PaperPlaneIcon />}
                        </span>

                        <div className="ps-mobile-history-info">
                          <strong>{titleText}</strong>
                          <span>{formatMobileHistoryDate(it.created_at)}</span>
                        </div>

                        <div className="ps-mobile-history-right">
                          <span className={`ps-mobile-history-amt${isRedAmount ? ' red' : ''}`}>
                            {meta.prefix}
                            {formatNairaFromKobo(it.amount_kobo)}
                          </span>
                          <span className={`ps-mobile-history-status ${st.tone}`}>{st.label}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      </div>

      {/* Desktop View (> 480px) */}
      <div className="ps-desktop-history-view">
      {/* Page Title, Breadcrumb & Top-Right Export CSV CTA */}
      <div className="ps-page-top">
        <div>
          <h1 className="ps-page-title">Transactions</h1>
          <nav className="ps-breadcrumb" aria-label="Breadcrumb">
            <button type="button" onClick={() => navigate('/dashboard')}>
              Dashboard
            </button>
            <span>/</span>
            <span>Transactions</span>
          </nav>
        </div>

        <button
          type="button"
          className="ps-hero-btn-primary"
          onClick={() => setStmtOpen(true)}
        >
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path
              d="M10 3v9m0-9-3.5 3.5M10 3l3.5 3.5M4 13v2.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V13"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span>Export Statement CSV</span>
        </button>
      </div>

      <ApiAlert error={error} onRetry={() => loadFeed(page, searchQuery)} onNavigate={navigate} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      {/* Main Ledger Card */}
      <section className="ps-panel" aria-label="Transaction and Splits History">
        <div className="ps-panel-head" style={{ flexWrap: 'wrap', gap: '12px' }}>
          <h2 className="ps-panel-title" style={{ margin: 0, fontSize: '1.05rem' }}>
            Transaction &amp; Splits History
          </h2>

          <div className="ps-activity-tools">
            <form onSubmit={handleSearchSubmit} className="ps-search-box" style={{ width: 210 }}>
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
            </form>

            <div className="ps-filter-pills" role="tablist" aria-label="Filter transactions">
              {[
                ['ALL', 'All'],
                ['WALLET', 'Wallet'],
                ['BENEFICIARY', 'Beneficiary'],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tabFilter === id}
                  className={`ps-filter-pill${tabFilter === id ? ' active' : ''}`}
                  onClick={() => setTabFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {loading ? (
          <LoadingBlock label="Loading transaction feed..." />
        ) : filteredItems.length === 0 ? (
          <EmptyState
            title="No transactions found"
            description={
              searchQuery || tabFilter !== 'ALL'
                ? 'Try clearing your search or switching back to All transactions.'
                : 'Salary credits, wallet allocations, and beneficiary payouts will appear here.'
            }
            actionLabel={searchQuery || tabFilter !== 'ALL' ? 'Reset Filters' : undefined}
            onAction={
              searchQuery || tabFilter !== 'ALL'
                ? () => {
                    setSearchQuery('');
                    setTabFilter('ALL');
                  }
                : undefined
            }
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
                      onChange={toggleAll}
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
                {filteredItems.map((it) => {
                  const meta = classifyRowMeta(it);
                  const st = mapStatusLabel(it.status);
                  const refText = it.reference || `PAY-${String(it.id).slice(0, 8).toUpperCase()}`;
                  const destText = it.description || it.wallet_name || it.type;
                  return (
                    <tr
                      key={it.id}
                      style={{ cursor: 'pointer' }}
                      onClick={() => openDetail(it.id, it)}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${refText}`}
                          checked={Boolean(selectedIds[it.id])}
                          onChange={(e) =>
                            setSelectedIds((prev) => ({ ...prev, [it.id]: e.target.checked }))
                          }
                        />
                      </td>
                      <td className="mono" style={{ fontSize: '0.8rem', color: '#111827' }}>
                        {refText}
                      </td>
                      <td>
                        <div className="ps-row-dest">
                          <span className={`ps-tx-badge-icon ${meta.variant}`} aria-hidden="true">
                            <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                              <circle cx="10" cy="10" r="6" stroke="currentColor" strokeWidth="1.7" />
                              <path d="M10 7v6M7 10h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                            </svg>
                          </span>
                          <span style={{ color: '#111827', fontWeight: 500 }}>{destText}</span>
                        </div>
                      </td>
                      <td>
                        <span className="ps-cat-badge">{meta.category}</span>
                      </td>
                      <td className="muted">{formatFigmaTxDate(it.created_at)}</td>
                      <td>
                        <span className={`ps-status-pill ${st.tone}`}>{st.label}</span>
                      </td>
                      <td>
                        <strong className={meta.amountClass}>
                          {meta.prefix}
                          {formatNairaFromKobo(it.amount_kobo)}
                        </strong>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          className="ps-row-arrow"
                          aria-label="Open transaction details"
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            openDetail(it.id, it);
                          }}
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

        {/* Footer with Count & Numbered Pagination */}
        <div className="ps-table-footer" style={{ flexWrap: 'wrap', gap: '12px' }}>
          <span className="muted text-xs">
            Showing {filteredItems.length} of {totalItems.toLocaleString()} activity entries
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
            {pageNumbers.map((num) => (
              <button
                key={num}
                type="button"
                className={`ps-page-btn${page === num ? ' active' : ''}`}
                onClick={() => setPage(num)}
              >
                {num}
              </button>
            ))}
            {totalPages > 5 && (
              <>
                <span className="muted text-xs" style={{ padding: '0 4px' }}>
                  ...
                </span>
                <button
                  type="button"
                  className={`ps-page-btn${page === totalPages ? ' active' : ''}`}
                  onClick={() => setPage(totalPages)}
                >
                  {totalPages}
                </button>
              </>
            )}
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

      {/* Figma Transaction Details Drawer (Desktop) & Full-Screen Mobile Details (Screenshot 152810) */}
      {detail && (() => {
        const st = mapStatusLabel(detail.status);
        const rowMeta = detail._row ? classifyRowMeta(detail._row) : null;
        const categoryLabel = rowMeta?.category || detail.category || 'Savings';
        const destType =
          rowMeta?.variant === 'beneficiary'
            ? 'Beneficiary'
            : rowMeta?.variant === 'salary'
              ? 'Salary Clearing'
              : 'Wallet';
        const amountLabel =
          rowMeta?.variant === 'salary' ? 'Total Received Amount' : 'Total Disbursed Amount';
        const recipientName =
          detail.destination ||
          detail._row?.wallet_name ||
          detail._row?.description ||
          'Emergency Buffer';
        const timestampText = formatReceiptTimestamp(
          detail.created_at || detail.settled_at || detail._row?.created_at
        );
        const refCode =
          detail.reference ||
          detail._row?.reference ||
          `PAY-${String(detail.id).slice(0, 8).toUpperCase()}`;

        return (
          <>
            {/* Mobile Full-Screen History - Details View (<= 480px) */}
            <div
              className="ps-mobile-tx-details-page fade-in"
              role="dialog"
              aria-modal="true"
              aria-labelledby="mobile-tx-details-title"
            >
              <div className="ps-mobile-tx-details-header">
                <button
                  type="button"
                  className="auth-mobile-back-btn"
                  aria-label="Back to History"
                  onClick={() => setDetail(null)}
                >
                  &larr;
                </button>
                <h1 id="mobile-tx-details-title">Details</h1>
              </div>

              {detail.status === 'UNCERTAIN' && (
                <div style={{ marginBottom: '12px' }}>
                  <UncertainTransferNotice amountKobo={detail.amount_kobo} />
                </div>
              )}

              <div className="ps-mobile-tx-details-card">
                <span className="ps-mobile-tx-cat-pill">{categoryLabel}</span>

                <div className="ps-mobile-tx-amt-row">
                  <strong>{formatNairaFromKobo(detail.amount_kobo)}</strong>
                  <span className={`ps-mobile-history-status ${st.tone}`}>{st.label}</span>
                </div>

                <hr className="ps-mobile-tx-divider" />

                <div className="ps-mobile-tx-meta-list">
                  <div className="ps-mobile-tx-meta-row">
                    <span>Settlement Reference</span>
                    <strong>Ref: {refCode}</strong>
                  </div>
                  <div className="ps-mobile-tx-meta-row">
                    <span>Recipient/Destination</span>
                    <strong>{recipientName}</strong>
                  </div>
                  <div className="ps-mobile-tx-meta-row">
                    <span>Time Stamp</span>
                    <strong>{timestampText}</strong>
                  </div>
                  <div className="ps-mobile-tx-meta-row">
                    <span>Destination Type</span>
                    <strong>{destType}</strong>
                  </div>
                </div>

                {detail.failure_reason && (
                  <div className="alert alert-danger" style={{ marginTop: '14px' }}>
                    <span className="text-sm">Reason: {detail.failure_reason}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Desktop Drawer Modal (> 480px) */}
            <div
              className="ps-tx-drawer-backdrop ps-desktop-tx-drawer"
              role="presentation"
              onClick={() => setDetail(null)}
            >
              <div
                className="ps-tx-drawer-card fade-in"
                role="dialog"
                aria-modal="true"
                aria-labelledby="tx-details-title"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="ps-tx-drawer-head">
                  <h2 id="tx-details-title">Transaction Details</h2>
                  <button
                    type="button"
                    className="ps-tx-drawer-close"
                    aria-label="Close transaction details"
                    onClick={() => setDetail(null)}
                  >
                    &times;
                  </button>
                </div>

                {detail.status === 'UNCERTAIN' && (
                  <div style={{ marginBottom: '12px' }}>
                    <UncertainTransferNotice amountKobo={detail.amount_kobo} />
                  </div>
                )}

                <div className="ps-tx-amount-box">
                  <div className="ps-tx-amount-label">{amountLabel}</div>
                  <div className="ps-tx-amount-value">{formatNairaFromKobo(detail.amount_kobo)}</div>
                  <span className={`ps-status-pill ${st.tone}`}>{st.label}</span>
                </div>

                <div className="ps-tx-meta-box">
                  <div className="ps-tx-meta-row">
                    <span className="ps-tx-meta-key">Recipient / Destination</span>
                    <strong className="ps-tx-meta-val">{recipientName}</strong>
                  </div>
                  <div className="ps-tx-meta-row">
                    <span className="ps-tx-meta-key">Destination Type</span>
                    <strong className="ps-tx-meta-val">{destType}</strong>
                  </div>
                  <div className="ps-tx-meta-row">
                    <span className="ps-tx-meta-key">Timestamp</span>
                    <span className="ps-tx-meta-val">{timestampText}</span>
                  </div>
                  <div className="ps-tx-meta-row">
                    <span className="ps-tx-meta-key">Settlement Reference</span>
                    <span className="ps-tx-meta-val">Ref: {refCode}</span>
                  </div>
                </div>

                {detail.failure_reason && (
                  <div className="alert alert-danger" style={{ marginTop: '12px' }}>
                    <span className="text-sm">Reason: {detail.failure_reason}</span>
                  </div>
                )}

                {detail.reversal_events?.length > 0 && (
                  <div className="alert alert-warning" style={{ marginTop: '12px' }}>
                    <div className="stack-xs">
                      <strong>Reversal History</strong>
                      <p className="text-xs">
                        Restored payout funds return to their original clearing source; internal USER_SAVINGS wallet allocations remain untouched.
                      </p>
                      {detail.reversal_events.map((rv) => (
                        <div key={rv.id} className="text-xs mono">
                          {rv.reversal_type}: {formatNairaFromKobo(rv.amount_kobo)}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="ps-tx-drawer-foot">
                  <button
                    type="button"
                    className="ps-tx-export-btn"
                    disabled={busy}
                    onClick={() => {
                      const id = detail.id;
                      setDetail(null);
                      openReceipt(id);
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                      <path
                        d="M10 3v9m0-9-3.5 3.5M10 3l3.5 3.5M4 13v2.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V13"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span>Export</span>
                  </button>
                </div>
              </div>
            </div>
          </>
        );
      })()}

      {/* Official Receipt Modal */}
      <Modal open={Boolean(receipt)} title="Official PaySplit Receipt" onClose={() => setReceipt(null)}>
        {receipt && (
          <div className="stack-md">
            <div className="stack-xs text-sm">
              <div className="row-between">
                <span className="muted">Receipt #</span>
                <strong className="mono">{receipt.receipt_number}</strong>
              </div>
              <div className="row-between">
                <span className="muted">Amount</span>
                <strong className="mono">{formatNairaFromKobo(receipt.transaction.amount_kobo)}</strong>
              </div>
              <div className="row-between">
                <span className="muted">Status</span>
                <StatusBadge status={receipt.transaction.status} />
              </div>
              <div className="row-between">
                <span className="muted">Generated</span>
                <span>{formatUtcDateTime(receipt.generated_at)}</span>
              </div>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => window.print()}>
              Print / Save PDF
            </button>
          </div>
        )}
      </Modal>

      {/* Export Statement CSV / PDF Modal */}
      <Modal open={stmtOpen} title="Export Statement" onClose={() => setStmtOpen(false)}>
        <form onSubmit={handleExport} className="stack-md">
          <div>
            <label htmlFor="stmt-format">Format</label>
            <select
              id="stmt-format"
              value={stmtForm.format}
              onChange={(e) => setStmtForm({ ...stmtForm, format: e.target.value })}
            >
              <option value="csv">Formula-Safe CSV (.csv)</option>
              <option value="pdf">Official PDF Statement (.pdf)</option>
            </select>
          </div>
          <div>
            <label htmlFor="stmt-preset">Period Preset</label>
            <select
              id="stmt-preset"
              value={stmtForm.preset}
              onChange={(e) => setStmtForm({ ...stmtForm, preset: e.target.value })}
            >
              <option value="last_30_days">Last 30 Days</option>
              <option value="current_month">Current Month</option>
              <option value="previous_month">Previous Month</option>
              <option value="custom">Custom Range (max 366 days)</option>
            </select>
          </div>
          {stmtForm.preset === 'custom' && (
            <div className="form-grid">
              <div>
                <label htmlFor="stmt-from">From Date</label>
                <input
                  id="stmt-from"
                  type="date"
                  required
                  value={stmtForm.from_date}
                  onChange={(e) => setStmtForm({ ...stmtForm, from_date: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="stmt-to">To Date</label>
                <input
                  id="stmt-to"
                  type="date"
                  required
                  value={stmtForm.to_date}
                  onChange={(e) => setStmtForm({ ...stmtForm, to_date: e.target.value })}
                />
              </div>
            </div>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Generating...' : 'Download Statement'}
          </button>
        </form>
      </Modal>
    </div>
  );
}
