import { useCallback, useEffect, useState } from 'react';
import { ApiAlert, EmptyState, LoadingBlock, Modal, StatusBadge } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { walletsService } from '../../services/walletsService';
import {
  formatNairaFromKobo,
  formatPercentFromBps,
  formatUtcDateTime,
  koboStringToNairaInput,
  nairaInputToKoboString,
} from '../../utils/kobo';

export function WalletsPage({ navigate }) {
  const { user } = useAuth();
  const [wallets, setWallets] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [activity, setActivity] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  // Create/edit modal
  const [createOpen, setCreateOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [form, setForm] = useState({ name: '', category: '', target_naira: '', description: '' });

  // Move to salary modal
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveNaira, setMoveNaira] = useState('');

  const loadWallets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await walletsService.list();
      const items = res.items || [];
      setWallets(items);
      if (items.length > 0 && (!selectedId || !items.some((w) => w.id === selectedId))) {
        setSelectedId(items[0].id);
      } else if (items.length === 0) {
        setSelectedId(null);
        setDetail(null);
        setActivity([]);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  const loadDetail = useCallback(async (walletId) => {
    if (!walletId) return;
    try {
      const [d, act] = await Promise.all([
        walletsService.get(walletId),
        walletsService.getActivity(walletId, 1, 20),
      ]);
      setDetail(d);
      setActivity(act.items || []);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    loadWallets();
  }, [loadWallets]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const openCreate = () => {
    setEditMode(false);
    setForm({ name: '', category: '', target_naira: '', description: '' });
    setCreateOpen(true);
  };

  const openEdit = () => {
    if (!detail) return;
    setEditMode(true);
    setForm({
      name: detail.name || '',
      category: detail.category || '',
      target_naira: detail.target_amount_kobo ? koboStringToNairaInput(detail.target_amount_kobo) : '',
      description: detail.description || '',
    });
    setCreateOpen(true);
  };

  const handleSaveWallet = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const payload = {
        name: form.name.trim(),
        category: form.category.trim() || undefined,
        description: form.description.trim() || undefined,
        target_amount_kobo: form.target_naira.trim() ? nairaInputToKoboString(form.target_naira) : undefined,
      };
      if (editMode && detail) {
        await walletsService.update(detail.id, payload);
        setNotice('Wallet updated.');
      } else {
        const created = await walletsService.create(payload);
        setSelectedId(created.id);
        setNotice('Savings wallet created.');
      }
      setCreateOpen(false);
      await loadWallets();
      if (selectedId) await loadDetail(selectedId);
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
      setSelectedId(null);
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
      await Promise.all([loadWallets(), loadDetail(detail.id)]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingBlock label="Loading savings wallets..." />;

  return (
    <div className="stack-md">
      <div className="row-between">
        <div>
          <h1>Goal Savings Wallets</h1>
          <p className="muted text-sm">
            Internal `USER_SAVINGS` accounts protected from unrelated bank payout reversals.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          + New Wallet
        </button>
      </div>

      <ApiAlert error={error} onRetry={loadWallets} onNavigate={navigate} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      {wallets.length === 0 ? (
        <EmptyState
          title="No wallets created yet"
          description="Create internal goal wallets like Rent, Emergency Fund, or Taxes to automatically receive salary allocations."
          actionLabel="Create First Wallet"
          onAction={openCreate}
        />
      ) : (
        <div className="grid-2">
          <div className="stack-sm">
            {wallets.map((w) => {
              const pct = w.progress_bps !== null ? formatPercentFromBps(w.progress_bps) : null;
              return (
                <button
                  key={w.id}
                  type="button"
                  className="card stack-xs"
                  style={{
                    textAlign: 'left',
                    borderColor: selectedId === w.id ? 'var(--ps-primary)' : 'var(--ps-border)',
                  }}
                  onClick={() => setSelectedId(w.id)}
                >
                  <div className="row-between">
                    <strong>{w.name}</strong>
                    <span className="mono">{formatNairaFromKobo(w.balance_kobo)}</span>
                  </div>
                  <div className="text-xs muted">
                    {w.category || 'Savings Goal'}
                    {w.target_amount_kobo ? ` • Target ${formatNairaFromKobo(w.target_amount_kobo)}` : ''}
                  </div>
                  {pct && (
                    <div className="progress-track" aria-label={`Progress ${pct}`}>
                      <div className="progress-fill" style={{ width: pct }} />
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          <div className="card stack-md">
            {detail ? (
              <>
                <div className="row-between">
                  <div>
                    <h2>{detail.name}</h2>
                    <span className="muted text-xs">{detail.category || 'Savings Goal'}</span>
                  </div>
                  <div className="btn-row">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={openEdit}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={user?.kyc_status !== 'APPROVED' || detail.available_balance_kobo === '0'}
                      onClick={() => setMoveOpen(true)}
                    >
                      Move to Salary
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busy || detail.available_balance_kobo !== '0'}
                      onClick={handleArchiveWallet}
                    >
                      Archive
                    </button>
                  </div>
                </div>

                <div className="stack-xs text-sm">
                  <div className="row-between">
                    <span className="muted">Available balance</span>
                    <strong className="mono">{formatNairaFromKobo(detail.available_balance_kobo)}</strong>
                  </div>
                  <div className="row-between">
                    <span className="muted">Target amount</span>
                    <strong className="mono">
                      {detail.target_amount_kobo ? formatNairaFromKobo(detail.target_amount_kobo) : 'No target'}
                    </strong>
                  </div>
                  <div className="row-between">
                    <span className="muted">Total allocated into wallet</span>
                    <span className="mono">{formatNairaFromKobo(detail.total_allocated_kobo)}</span>
                  </div>
                  <div className="row-between">
                    <span className="muted">Total moved back to salary</span>
                    <span className="mono">{formatNairaFromKobo(detail.total_moved_back_kobo || '0')}</span>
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
                  <h3>Wallet Activity</h3>
                  {activity.length === 0 ? (
                    <EmptyState
                      title="No wallet activity yet"
                      description="Allocations into this wallet and returns back to salary clearing will appear here."
                    />
                  ) : (
                    <div className="stack-xs">
                      {activity.map((item) => (
                        <div key={item.id} className="row-between text-sm" style={{ borderBottom: '1px solid var(--ps-border)', paddingBottom: '0.4rem' }}>
                          <div>
                            <div>{item.description || item.event_type}</div>
                            <div className="text-xs muted">{formatUtcDateTime(item.created_at)}</div>
                          </div>
                          <div className="mono">
                            {item.direction === 'CREDIT' ? '+' : '-'}
                            {formatNairaFromKobo(item.amount_kobo)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <EmptyState title="Select a wallet" description="Choose a savings wallet to inspect activity and linked rules." />
            )}
          </div>
        </div>
      )}

      <Modal open={createOpen} title={editMode ? 'Edit Wallet' : 'Create Savings Wallet'} onClose={() => setCreateOpen(false)}>
        <form onSubmit={handleSaveWallet} className="stack-md">
          <div>
            <label htmlFor="wallet-name">Wallet name</label>
            <input
              id="wallet-name"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="wallet-category">Category (optional)</label>
            <input
              id="wallet-category"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              placeholder="e.g. Housing, Emergency, Tax"
            />
          </div>
          <div>
            <label htmlFor="wallet-target">Target amount (NGN, optional)</label>
            <input
              id="wallet-target"
              value={form.target_naira}
              onChange={(e) => setForm({ ...form, target_naira: e.target.value })}
              placeholder="500000.00"
            />
          </div>
          <div>
            <label htmlFor="wallet-desc">Description (optional)</label>
            <textarea
              id="wallet-desc"
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving...' : editMode ? 'Save Changes' : 'Create Wallet'}
          </button>
        </form>
      </Modal>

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
