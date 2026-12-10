import { useCallback, useEffect, useState } from 'react';
import { ApiAlert, EmptyState, LoadingBlock, Modal, StatusBadge } from '../../components/States';
import { beneficiariesService } from '../../services/beneficiariesService';
import { formatNairaFromKobo, formatUtcDateTime } from '../../utils/kobo';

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

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [form, setForm] = useState({
    name: '',
    category: '',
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
    const defaultBank = banks[0] || { code: '', name: '' };
    setForm({
      name: '',
      category: '',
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
    setForm({
      name: detail.name || '',
      category: detail.category || '',
      bank_code: detail.bank_code || '',
      bank_name: detail.bank_name || '',
      account_number: '',
      account_name: detail.account_name || '',
      default_narration: detail.default_narration || '',
    });
    setModalOpen(true);
  };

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

  const handleSave = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (editTarget) {
        await beneficiariesService.update(editTarget.id, {
          name: form.name.trim(),
          category: form.category.trim() || undefined,
          default_narration: form.default_narration.trim() || undefined,
        });
        setNotice('Beneficiary updated.');
      } else {
        const created = await beneficiariesService.create({
          name: form.name.trim(),
          category: form.category.trim() || undefined,
          bank_code: form.bank_code,
          bank_name: form.bank_name,
          account_number: form.account_number.trim(),
          account_name: form.account_name.trim() || form.name.trim(),
          default_narration: form.default_narration.trim() || undefined,
        });
        setSelectedId(created.id);
        setNotice('Beneficiary saved securely (AES-256-GCM encrypted).');
      }
      setModalOpen(false);
      await loadAll();
      if (selectedId) await loadDetail(selectedId);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleArchive = async () => {
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      await beneficiariesService.archive(detail.id);
      setNotice(`Beneficiary "${detail.name}" archived.`);
      setSelectedId(null);
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingBlock label="Loading beneficiaries..." />;

  return (
    <div className="stack-md">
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

      <Modal open={modalOpen} title={editTarget ? 'Edit Beneficiary' : 'Add Bank Beneficiary'} onClose={() => setModalOpen(false)}>
        <form onSubmit={handleSave} className="stack-md">
          {!editTarget && (
            <>
              <div>
                <label htmlFor="ben-bank">Bank</label>
                <select
                  id="ben-bank"
                  required
                  value={form.bank_code}
                  onChange={(e) => {
                    const selected = banks.find((bk) => bk.code === e.target.value);
                    setForm({ ...form, bank_code: e.target.value, bank_name: selected?.name || e.target.value });
                  }}
                >
                  <option value="">Select Nigerian bank</option>
                  {banks.map((bk) => (
                    <option key={bk.code} value={bk.code}>
                      {bk.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ben-acct">10-digit NUBAN Account Number</label>
                <div className="row-gap">
                  <input
                    id="ben-acct"
                    required
                    maxLength={10}
                    pattern="\d{10}"
                    value={form.account_number}
                    onChange={(e) => setForm({ ...form, account_number: e.target.value })}
                    placeholder="0123456789"
                  />
                  <button type="button" className="btn btn-secondary" onClick={handleResolve} disabled={resolving}>
                    {resolving ? 'Resolving...' : 'Resolve Name'}
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="ben-acct-name">Resolved Account Name</label>
                <input
                  id="ben-acct-name"
                  required
                  value={form.account_name}
                  onChange={(e) => setForm({ ...form, account_name: e.target.value })}
                />
              </div>
            </>
          )}

          <div>
            <label htmlFor="ben-nickname">Display Label</label>
            <input
              id="ben-nickname"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Mum Monthly Allowance"
            />
          </div>
          <div>
            <label htmlFor="ben-cat">Category (optional)</label>
            <input
              id="ben-cat"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="ben-narration">Default Transfer Narration (optional)</label>
            <input
              id="ben-narration"
              value={form.default_narration}
              onChange={(e) => setForm({ ...form, default_narration: e.target.value })}
            />
          </div>

          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving...' : editTarget ? 'Update Beneficiary' : 'Save Beneficiary'}
          </button>
        </form>
      </Modal>
    </div>
  );
}
