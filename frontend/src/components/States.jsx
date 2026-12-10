import React from 'react';
import { formatNairaFromKobo } from '../utils/kobo';

const STATUS_META = {
  CONFIRMED: { label: 'Confirmed', cls: 'badge-success' },
  CONFIRMED_SALARY: { label: 'Confirmed Salary', cls: 'badge-success' },
  APPROVED: { label: 'Approved', cls: 'badge-success' },
  ACTIVE: { label: 'Active', cls: 'badge-success' },
  COMPLETED: { label: 'Completed', cls: 'badge-success' },
  SUCCESSFUL: { label: 'Successful', cls: 'badge-success' },
  SETTLED: { label: 'Settled', cls: 'badge-success' },
  ALLOCATED: { label: 'Allocated', cls: 'badge-success' },
  RESOLVED: { label: 'Resolved', cls: 'badge-success' },

  PENDING: { label: 'Pending', cls: 'badge-warning' },
  INITIATED: { label: 'Initiated', cls: 'badge-warning' },
  PROCESSING: { label: 'Processing', cls: 'badge-warning' },
  IN_PROGRESS: { label: 'In Progress', cls: 'badge-warning' },
  DRAFT: { label: 'Draft', cls: 'badge-warning' },
  PAUSED: { label: 'Paused', cls: 'badge-neutral' },
  UNDER_REVIEW: { label: 'Under Review', cls: 'badge-warning' },
  HELD_UNCLASSIFIED: { label: 'Held (Unclassified Credit)', cls: 'badge-warning' },
  NON_SALARY_HOLD: { label: 'Held (Non-Salary Review)', cls: 'badge-warning' },
  NON_SALARY_CREDIT: { label: 'Non-Salary Hold', cls: 'badge-warning' },
  SKIPPED_INSUFFICIENT_FUNDS: { label: 'Skipped (Insufficient Funds)', cls: 'badge-warning' },
  PARTIALLY_ALLOCATED: { label: 'Partially Allocated', cls: 'badge-warning' },

  // UNCERTAIN must never use red/failed styling: show calm reconciling state.
  UNCERTAIN: { label: 'Verifying outcome with bank', cls: 'badge-uncertain' },
  RECONCILIATION_CONFLICT: { label: 'Reconciliation Conflict', cls: 'badge-warning' },
  OPEN: { label: 'Conflict Open', cls: 'badge-warning' },

  PARTIALLY_REVERSED: { label: 'Partially Reversed', cls: 'badge-reversed' },
  REVERSED: { label: 'Reversed (Funds Restored)', cls: 'badge-reversed' },
  REFUNDED: { label: 'Refunded', cls: 'badge-reversed' },

  FAILED: { label: 'Failed', cls: 'badge-danger' },
  REJECTED: { label: 'Rejected', cls: 'badge-danger' },
  DEAD_LETTER: { label: 'Dead Letter', cls: 'badge-danger' },
};

export function StatusBadge({ status }) {
  const key = String(status || 'UNKNOWN').toUpperCase();
  const meta = STATUS_META[key] || { label: key.replace(/_/g, ' '), cls: 'badge-neutral' };
  return <span className={`badge ${meta.cls}`}>{meta.label}</span>;
}

export function LoadingBlock({ label = 'Loading PaySplit data...' }) {
  return (
    <div className="empty-state" role="status" aria-live="polite">
      <div className="stack-xs">
        <div className="skeleton-line" style={{ width: '44%', height: '20px', margin: '0 auto' }} />
        <div className="skeleton-line" style={{ width: '72%', height: '14px', margin: '0 auto' }} />
        <p className="muted text-sm">{label}</p>
      </div>
    </div>
  );
}

export function EmptyState({ title, description, actionLabel, onAction }) {
  return (
    <div className="empty-state">
      <div className="stack-sm">
        <h3>{title}</h3>
        <p className="muted text-sm">{description}</p>
        {actionLabel && onAction && (
          <div>
            <button type="button" className="btn btn-primary" onClick={onAction}>
              {actionLabel}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function NetworkErrorRetry({ error, onRetry }) {
  return (
    <div className="alert alert-danger" role="alert">
      <div className="row-between">
        <div>
          <strong>Connection issue</strong>
          <p className="text-sm">{error?.message || 'Unable to reach PaySplit servers.'}</p>
        </div>
        {onRetry && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
    </div>
  );
}

export function ApiAlert({ error, onRetry, onNavigate }) {
  if (!error) return null;
  if (error.isNetworkError || error.status === 0) {
    return <NetworkErrorRetry error={error} onRetry={onRetry} />;
  }

  const code = error.code || '';
  const isUncertainConflict = code === 'UNCERTAIN_OPERATION_RECONCILIATION_REQUIRED';
  const isKycGate = error.status === 403 && (code === 'KYC_REQUIRED' || /kyc/i.test(error.message || ''));
  const isIdemHold = error.status === 409;

  const toneClass = isUncertainConflict
    ? 'alert-uncertain'
    : isKycGate || isIdemHold
      ? 'alert-warning'
      : 'alert-danger';

  return (
    <div className={`alert ${toneClass}`} role="alert">
      <div className="row-between">
        <div className="stack-xs">
          <strong>
            {isUncertainConflict
              ? 'Outcome verification in progress'
              : isKycGate
                ? 'Identity verification required (Pre-KYC Restriction)'
                : isIdemHold
                  ? 'Action held or conflict detected'
                  : 'Request could not be completed'}
          </strong>
          <p className="text-sm">{error.message}</p>
          {error.requestId && <span className="text-xs muted">Reference ID: {error.requestId}</span>}
        </div>
        <div className="row-gap">
          {isKycGate && onNavigate && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('/onboarding/kyc')}>
              Complete KYC
            </button>
          )}
          {onRetry && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function KycGateBanner({ kycStatus, emailVerified, onStartKyc, onResendEmail }) {
  if (!emailVerified) {
    return (
      <div className="alert alert-warning" role="status">
        <div className="row-between">
          <div>
            <strong>Verify your email address</strong>
            <p className="text-sm">Email verification is required before completing KYC or provisioning a collection account.</p>
          </div>
          {onResendEmail && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onResendEmail}>
              Verify Email
            </button>
          )}
        </div>
      </div>
    );
  }
  if (kycStatus !== 'APPROVED') {
    return (
      <div className="alert alert-warning" role="status">
        <div className="row-between">
          <div>
            <strong>KYC status: {kycStatus || 'UNVERIFIED'}</strong>
            <p className="text-sm">
              You can configure wallets, beneficiaries, and draft rules now, but salary collection accounts, active rules, and split executions stay locked until KYC is approved.
            </p>
          </div>
          {onStartKyc && (
            <button type="button" className="btn btn-primary btn-sm" onClick={onStartKyc}>
              {kycStatus === 'PENDING' ? 'Continue KYC Verification' : 'Verify Identity'}
            </button>
          )}
        </div>
      </div>
    );
  }
  return null;
}

export function SessionExpiredBanner({ message, onDismiss }) {
  if (!message) return null;
  return (
    <div className="alert alert-warning" role="alert">
      <div className="row-between">
        <div>
          <strong>Session Expired (401)</strong>
          <p className="text-sm">{message}</p>
        </div>
        {onDismiss && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}

export function UnclassifiedHoldBanner({ count, onReview }) {
  if (!count) return null;
  return (
    <div className="alert alert-warning" role="status">
      <div className="row-between">
        <div>
          <strong>{count} held unclassified credit{count > 1 ? 's' : ''}</strong>
          <p className="text-sm">
            Settled inflows marked as non-salary or pending review remain safely isolated in Non-Salary Hold and are excluded from salary allocation.
          </p>
        </div>
        {onReview && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onReview}>
            Inspect Credits
          </button>
        )}
      </div>
    </div>
  );
}

export function UncertainTransferNotice({ amountKobo }) {
  return (
    <div className="alert alert-uncertain" role="status">
      <strong>Verifying outcome with bank</strong>
      <p className="text-sm">
        {amountKobo ? `${formatNairaFromKobo(amountKobo)} transfer ` : 'This transfer '}
        has an uncertain bank confirmation state. Funds remain safely reserved while PaySplit reconciles with the bank—do not treat this as a final failure or duplicate the transfer.
      </p>
    </div>
  );
}

export function Modal({ open, title, onClose, children }) {
  if (!open) return null;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div className="modal-card stack-md">
        <div className="row-between">
          <h2 id="modal-title">{title}</h2>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} aria-label="Close modal">
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || 'Unexpected rendering error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="container" style={{ paddingTop: '3rem' }}>
          <div className="card stack-md">
            <h2>Something went wrong</h2>
            <p className="muted">{this.state.message}</p>
            <div>
              <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
                Reload PaySplit
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
