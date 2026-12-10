import { useCallback, useEffect, useState } from 'react';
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

export function TransactionsPage({ navigate }) {
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [filters, setFilters] = useState({ q: '', type: '', status: '', from_date: '', to_date: '' });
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
    format: 'pdf',
    preset: 'last_30_days',
    from_date: '',
    to_date: '',
  });

  const loadFeed = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const res = await transactionsService.list({
          ...filters,
          page: targetPage,
          page_size: 20,
        });
        setItems(res.items || []);
        setTotalPages(res.total_pages || 1);
      } catch (err) {
        setError(err);
      } finally {
        setLoading(false);
      }
    },
    [filters, page]
  );

  useEffect(() => {
    loadFeed(page);
  }, [page, loadFeed]);

  const handleSearch = (e) => {
    e.preventDefault();
    setPage(1);
    loadFeed(1);
  };

  const openDetail = async (txId) => {
    setBusy(true);
    setError(null);
    try {
      const res = await transactionsService.get(txId);
      setDetail(res);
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
        type: filters.type || undefined,
        status: filters.status || undefined,
      });
      setStmtOpen(false);
      setNotice(`Statement downloaded (${filename}).`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const hasActiveFilters = Boolean(filters.q || filters.type || filters.status || filters.from_date || filters.to_date);

  return (
    <div className="stack-md">
      <div className="row-between">
        <div>
          <h1>Transactions & Statements</h1>
          <p className="muted text-sm">Double-entry ledger audit trail, receipts, reversals, and CSV/PDF statements.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setStmtOpen(true)}>
          Export Statement
        </button>
      </div>

      <ApiAlert error={error} onRetry={() => loadFeed(page)} onNavigate={navigate} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      <form onSubmit={handleSearch} className="card form-grid">
        <div>
          <label htmlFor="tx-search">Search description or wallet</label>
          <input
            id="tx-search"
            value={filters.q}
            onChange={(e) => setFilters({ ...filters, q: e.target.value })}
            placeholder="Search..."
          />
        </div>
        <div>
          <label htmlFor="tx-type">Event Type</label>
          <select id="tx-type" value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value })}>
            <option value="">All types</option>
            <option value="CREDIT_CLASSIFIED_AS_SALARY">Confirmed Salary</option>
            <option value="UNCLASSIFIED_CREDIT_RECEIVED">Held Unclassified Credit</option>
            <option value="WALLET_ALLOCATION">Wallet Allocation</option>
            <option value="PAYOUT_RESERVED">Payout Reserved</option>
            <option value="PAYOUT_SETTLED">Payout Settled</option>
            <option value="PAYOUT_REVERSED">Payout Reversed</option>
            <option value="WALLET_TO_SALARY">Wallet-to-Salary Return</option>
            <option value="COLLECTION_REFUND">Chargeback / Collection Refund</option>
          </select>
        </div>
        <div>
          <label htmlFor="tx-status">Status</label>
          <select id="tx-status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
            <option value="">All statuses</option>
            <option value="SUCCESSFUL">Successful</option>
            <option value="PENDING">Pending</option>
            <option value="UNCERTAIN">Verifying outcome with bank</option>
            <option value="HELD_UNCLASSIFIED">Held (Unclassified)</option>
            <option value="PARTIALLY_REVERSED">Partially Reversed</option>
            <option value="REVERSED">Reversed</option>
            <option value="FAILED">Failed</option>
          </select>
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0.5rem' }}>
          <button type="submit" className="btn btn-primary">
            Apply Filters
          </button>
          {hasActiveFilters && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setFilters({ q: '', type: '', status: '', from_date: '', to_date: '' });
                setPage(1);
              }}
            >
              Reset
            </button>
          )}
        </div>
      </form>

      {loading ? (
        <LoadingBlock label="Loading transaction feed..." />
      ) : items.length === 0 ? (
        <EmptyState
          title={hasActiveFilters ? 'No transactions matching filters' : 'No transactions recorded yet'}
          description={
            hasActiveFilters
              ? 'Try clearing your search or status filter.'
              : 'Salary credits, wallet allocations, and beneficiary payouts will appear here.'
          }
          actionLabel={hasActiveFilters ? 'Clear Filters' : undefined}
          onAction={
            hasActiveFilters
              ? () => {
                  setFilters({ q: '', type: '', status: '', from_date: '', to_date: '' });
                  setPage(1);
                }
              : undefined
          }
        />
      ) : (
        <>
          <div className="card desktop-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Type / Description</th>
                  <th>Wallet</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.id}>
                    <td>{formatUtcDateTime(it.created_at)}</td>
                    <td>
                      <div><strong>{it.type}</strong></div>
                      <div className="text-xs muted">{it.description}</div>
                    </td>
                    <td>{it.wallet_name || '—'}</td>
                    <td className="mono">
                      {it.direction === 'DEBIT' ? '-' : '+'}
                      {formatNairaFromKobo(it.amount_kobo)}
                    </td>
                    <td><StatusBadge status={it.status} /></td>
                    <td>
                      <div className="btn-row">
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openDetail(it.id)}>
                          Details
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openReceipt(it.id)}>
                          Receipt
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mobile-list">
            {items.map((it) => (
              <div key={it.id} className="card stack-xs">
                <div className="row-between">
                  <strong>{it.type}</strong>
                  <StatusBadge status={it.status} />
                </div>
                <div className="mono">
                  {it.direction === 'DEBIT' ? '-' : '+'}
                  {formatNairaFromKobo(it.amount_kobo)}
                </div>
                <div className="text-xs muted">{it.description} • {formatUtcDateTime(it.created_at)}</div>
                <div className="btn-row">
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openDetail(it.id)}>
                    Details
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openReceipt(it.id)}>
                    Receipt
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="row-between">
            <span className="muted text-sm">Page {page} of {totalPages}</span>
            <div className="btn-row">
              <button type="button" className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </div>
          </div>
        </>
      )}

      <Modal open={Boolean(detail)} title="Transaction Detail" onClose={() => setDetail(null)}>
        {detail && (
          <div className="stack-md">
            {detail.status === 'UNCERTAIN' && <UncertainTransferNotice amountKobo={detail.amount_kobo} />}
            <div className="stack-xs text-sm">
              <div className="row-between">
                <span className="muted">Status</span>
                <StatusBadge status={detail.status} />
              </div>
              <div className="row-between">
                <span className="muted">Amount</span>
                <strong className="mono">{formatNairaFromKobo(detail.amount_kobo)}</strong>
              </div>
              <div className="row-between">
                <span className="muted">Fee</span>
                <span className="mono">{formatNairaFromKobo(detail.fee_kobo || '0')}</span>
              </div>
              <div className="row-between">
                <span className="muted">Reference</span>
                <span className="mono">{detail.reference}</span>
              </div>
              <div className="row-between">
                <span className="muted">Source</span>
                <span>{detail.source}</span>
              </div>
              <div className="row-between">
                <span className="muted">Destination</span>
                <span>{detail.destination}</span>
              </div>
              {detail.failure_reason && (
                <div className="alert alert-danger">
                  <span className="text-sm">Reason: {detail.failure_reason}</span>
                </div>
              )}
              {detail.reversal_events?.length > 0 && (
                <div className="alert alert-warning">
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
            </div>
          </div>
        )}
      </Modal>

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

      <Modal open={stmtOpen} title="Export Account Statement" onClose={() => setStmtOpen(false)}>
        <form onSubmit={handleExport} className="stack-md">
          <div>
            <label htmlFor="stmt-format">Format</label>
            <select
              id="stmt-format"
              value={stmtForm.format}
              onChange={(e) => setStmtForm({ ...stmtForm, format: e.target.value })}
            >
              <option value="pdf">PDF Statement (`fpdf2`)</option>
              <option value="csv">Formula-Safe CSV</option>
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
