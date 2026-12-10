import { useCallback, useEffect, useState } from 'react';
import { UiButton } from '../../components/DesignSystem';
import { ApiAlert, EmptyState, LoadingBlock, Modal, StatusBadge } from '../../components/States';
import { adminService } from '../../services/adminService';
import { newIdempotencyKey } from '../../services/apiClient';
import {
  formatNairaFromKobo,
  formatPercentFromBps,
  formatUtcDateTime,
  nairaInputToKoboString,
  parseKobo,
} from '../../utils/kobo';

function computeRulePreviewBreakdown(rules = [], amountKoboStr = '0') {
  const principal = parseKobo(amountKoboStr);
  let remaining = principal;
  const rows = rules.map((r) => {
    const requested =
      r.allocation_type === 'FIXED'
        ? parseKobo(r.fixed_amount_kobo || '0')
        : (principal * BigInt(r.percentage_bps || 0)) / 10000n;
    const allocated = requested <= remaining ? requested : 0n;
    const skipped = allocated === 0n && requested > 0n;
    if (!skipped) remaining -= allocated;
    return {
      ...r,
      requested_kobo: requested.toString(),
      allocated_kobo: allocated.toString(),
      status_preview: skipped ? 'SKIPPED_INSUFFICIENT_FUNDS' : 'WOULD_ALLOCATE',
    };
  });
  return { rows, remaining_kobo: remaining.toString() };
}

export function AdminPayInModal({ targetUser, open, onClose, onCompleted }) {
  const [preview, setPreview] = useState(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [amountNaira, setAmountNaira] = useState('100000');
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState(null);
  const [matchedExecution, setMatchedExecution] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open || !targetUser?.id) return;
    setSubmitResult(null);
    setMatchedExecution(null);
    setError(null);
    setLoadingPreview(true);
    adminService
      .previewTestPayin(targetUser.id)
      .then((res) => setPreview(res))
      .catch((err) => setError(err))
      .finally(() => setLoadingPreview(false));
  }, [open, targetUser?.id]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!targetUser) return;
    setError(null);
    setSubmitting(true);
    try {
      const kobo = nairaInputToKoboString(amountNaira);
      const res = await adminService.initiateTestPayin(
        { user_id: targetUser.id, amount_kobo: kobo },
        newIdempotencyKey()
      );
      setSubmitResult(res);
      if (onCompleted) onCompleted();
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckExecutionStatus = async () => {
    if (!submitResult?.reference || !targetUser?.id) return;
    setError(null);
    try {
      const [paymentsRes, execsRes] = await Promise.all([
        adminService.listSalaryPayments({ user_id: targetUser.id, page: 1, page_size: 10 }),
        adminService.listSplitExecutions({ page: 1, page_size: 20 }),
      ]);
      const payMatch = (paymentsRes.items || []).find((p) => p.provider_reference === submitResult.reference);
      if (payMatch) {
        const execMatch = (execsRes.items || []).find((ex) => ex.salary_payment_id === payMatch.id);
        setMatchedExecution({ payment: payMatch, execution: execMatch || null });
      }
    } catch (err) {
      setError(err);
    }
  };

  let previewBreakdown = { rows: [], remaining_kobo: '0' };
  let validAmountKobo = '0';
  try {
    validAmountKobo = nairaInputToKoboString(amountNaira);
    previewBreakdown = computeRulePreviewBreakdown(preview?.active_rules || [], validAmountKobo);
  } catch {
    previewBreakdown = { rows: [], remaining_kobo: '0' };
  }

  return (
    <Modal open={open} title={`Pay Salary — ${targetUser?.first_name || ''} ${targetUser?.last_name || ''}`} onClose={onClose}>
      <ApiAlert error={error} />

      {loadingPreview ? (
        <LoadingBlock label="Loading virtual account and active split rules..." />
      ) : submitResult ? (
        <div className="stack-md">
          <div className="alert alert-success">
            <div>
              <strong>Test Pay-In Initialized</strong>
              <div className="text-xs mono">Reference: {submitResult.reference}</div>
            </div>
            <StatusBadge status={matchedExecution?.payment?.status || submitResult.status} />
          </div>

          <div className="card-subtle stack-xs text-sm">
            <div className="row-between">
              <span className="muted">Amount</span>
              <strong className="mono">{formatNairaFromKobo(submitResult.amount_kobo)}</strong>
            </div>
            <div className="row-between">
              <span className="muted">Estimated Remaining Salary</span>
              <strong className="mono">
                {matchedExecution?.payment
                  ? formatNairaFromKobo(matchedExecution.payment.unallocated_available_kobo)
                  : formatNairaFromKobo(previewBreakdown.remaining_kobo)}
              </strong>
            </div>
          </div>

          {(submitResult.authorization_url || submitResult.payment_simulator_url) && (
            <div className="alert alert-uncertain">
              <div className="stack-xs">
                <strong>Sandbox Checkout / Bank Simulator Ready</strong>
                <span className="text-xs">
                  Complete sandbox payment{submitResult.virtual_account_number ? ` into account ${submitResult.virtual_account_number}` : ''} to fire the provider webhook into PaySplit.
                </span>
              </div>
              <div className="btn-row">
                {submitResult.authorization_url && (
                  <a
                    href={submitResult.authorization_url}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-primary btn-sm"
                  >
                    Open Provider Checkout
                  </a>
                )}
                {submitResult.payment_simulator_url && (
                  <a
                    href={submitResult.payment_simulator_url}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-outline btn-sm"
                  >
                    Open Monnify Simulator
                  </a>
                )}
              </div>
            </div>
          )}

          <div className="stack-xs">
            <strong>Rule-by-Rule Split Breakdown</strong>
            {(matchedExecution?.execution?.items || previewBreakdown.rows).length === 0 ? (
              <p className="text-sm muted">No active rules configured; funds remain in Salary Clearing.</p>
            ) : (
              <div className="stack-xs">
                {(matchedExecution?.execution?.items || previewBreakdown.rows).map((item, idx) => (
                  <div key={item.id || item.rule_id || idx} className="row-between text-sm card-subtle" style={{ padding: '0.6rem 0.75rem' }}>
                    <div>
                      <strong>{item.rule_name || item.name}</strong>
                      <div className="text-xs muted">
                        {item.target_type} {item.skip_reason ? `• ${item.skip_reason}` : ''}
                      </div>
                    </div>
                    <div className="row-gap">
                      <span className="mono">
                        {formatNairaFromKobo(item.allocated_amount_kobo || item.allocated_kobo || item.requested_kobo)}
                      </span>
                      <StatusBadge status={item.status || item.status_preview} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="btn-row">
            <UiButton variant="outline" size="sm" onClick={handleCheckExecutionStatus}>
              Refresh Split Outcome
            </UiButton>
            <UiButton variant="primary" size="sm" onClick={onClose}>
              Done
            </UiButton>
          </div>
        </div>
      ) : preview ? (
        <form onSubmit={handleSubmit} className="stack-md">
          <div className="kpi-card-blue stack-xs">
            <span className="kpi-label">Destination Dedicated Virtual Account</span>
            <strong className="mono" style={{ fontSize: '1.15rem' }}>{preview.virtual_account.account_number}</strong>
            <span className="text-xs muted">{preview.virtual_account.bank_name}</span>
          </div>

          <div>
            <label htmlFor="admin-payin-naira">Amount (₦)</label>
            <input
              id="admin-payin-naira"
              required
              value={amountNaira}
              onChange={(e) => setAmountNaira(e.target.value)}
              placeholder="100000.00"
            />
          </div>

          <div className="stack-xs">
            <strong>Active Split Rules ({preview.active_rules?.length || 0})</strong>
            {(preview.active_rules || []).length === 0 ? (
              <p className="text-sm muted">User has no active rules; credit will sit in Salary Clearing until allocated.</p>
            ) : (
              <div className="stack-xs">
                {previewBreakdown.rows.map((r) => (
                  <div key={r.id} className="row-between text-xs card-subtle" style={{ padding: '0.55rem 0.75rem' }}>
                    <div>
                      <strong>#{r.priority} {r.name}</strong> ({r.target_type})
                      <div className="muted">
                        {r.allocation_type === 'FIXED'
                          ? `Fixed ${formatNairaFromKobo(r.fixed_amount_kobo)}`
                          : `Percent ${formatPercentFromBps(r.percentage_bps)}`}
                      </div>
                    </div>
                    <div className="row-gap">
                      <span className="mono">{formatNairaFromKobo(r.allocated_kobo)}</span>
                      <StatusBadge status={r.status_preview} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="btn-row">
            <UiButton type="submit" variant="primary" size="lg" withArrow disabled={submitting}>
              {submitting ? 'Initiating Pay-In...' : 'Confirm & Initiate Paystack Test Pay-In'}
            </UiButton>
            <UiButton variant="outline" onClick={onClose}>
              Cancel
            </UiButton>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}

export function AdminTestRunsDrawer({ open, onClose }) {
  const [runs, setRuns] = useState([]);
  const [selectedRun, setSelectedRun] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const loadRuns = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminService.listTestPayins({ page: 1, page_size: 25 });
      setRuns(res.items || []);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setSelectedRun(null);
      loadRuns();
    }
  }, [open, loadRuns]);

  const inspectRun = async (id) => {
    try {
      const d = await adminService.getTestPayin(id);
      setSelectedRun(d);
    } catch (err) {
      setError(err);
    }
  };

  return (
    <Modal open={open} title="Admin Test Runs History" onClose={onClose}>
      <ApiAlert error={error} onRetry={loadRuns} />
      {loading ? (
        <LoadingBlock label="Loading admin test runs..." />
      ) : selectedRun ? (
        <div className="stack-md">
          <UiButton variant="textlink" size="sm" onClick={() => setSelectedRun(null)}>
            &larr; Back to All Test Runs
          </UiButton>
          <div className="card-subtle stack-xs text-sm">
            <div className="row-between">
              <span className="muted">Reference</span>
              <span className="mono">{selectedRun.provider_reference}</span>
            </div>
            <div className="row-between">
              <span className="muted">Gross Amount</span>
              <strong className="mono">{formatNairaFromKobo(selectedRun.gross_amount_kobo)}</strong>
            </div>
            <div className="row-between">
              <span className="muted">Net Credit</span>
              <strong className="mono">{formatNairaFromKobo(selectedRun.net_amount_kobo)}</strong>
            </div>
            <div className="row-between">
              <span className="muted">Classification</span>
              <StatusBadge status={selectedRun.classification} />
            </div>
            <div className="row-between">
              <span className="muted">Status</span>
              <StatusBadge status={selectedRun.status} />
            </div>
            <div className="row-between">
              <span className="muted">Timestamp</span>
              <span>{formatUtcDateTime(selectedRun.created_at)}</span>
            </div>
          </div>
        </div>
      ) : runs.length === 0 ? (
        <EmptyState
          title="No admin test runs yet"
          description="Pay-ins initiated via the Pay salary button for KYC-approved users will be audited here."
        />
      ) : (
        <div className="stack-xs">
          {runs.map((r) => (
            <button
              key={r.id}
              type="button"
              className="card-subtle row-between clickable-row"
              style={{ textAlign: 'left', width: '100%' }}
              onClick={() => inspectRun(r.id)}
            >
              <div>
                <strong className="mono text-sm">{formatNairaFromKobo(r.net_amount_kobo)}</strong>
                <div className="text-xs muted">{r.provider_reference}</div>
              </div>
              <div className="stack-xs" style={{ alignItems: 'flex-end' }}>
                <StatusBadge status={r.status} />
                <span className="text-xs muted">{formatUtcDateTime(r.created_at)}</span>
              </div>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
