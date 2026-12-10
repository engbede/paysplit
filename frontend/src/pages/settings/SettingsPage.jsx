import { useCallback, useEffect, useState } from 'react';
import { PasswordStrengthChecklist } from '../../components/PasswordStrengthChecklist';
import { ApiAlert, EmptyState, LoadingBlock, Modal } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { authService } from '../../services/authService';
import { notificationsService } from '../../services/notificationsService';
import { formatUtcDateTime } from '../../utils/kobo';
import { evaluatePasswordStrength, getPasswordPolicyError } from '../../utils/passwordPolicy';

export function SettingsPage({ navigate }) {
  const { user, loadUser, setUser } = useAuth();
  const [profile, setProfile] = useState({
    first_name: user?.first_name || '',
    last_name: user?.last_name || '',
    phone: user?.phone || '',
  });
  const [notifSettings, setNotifSettings] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [pwdForm, setPwdForm] = useState({ current_password: '', new_password: '', confirm_password: '' });
  const [closeOpen, setCloseOpen] = useState(false);
  const [closePwd, setClosePwd] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ns, nf] = await Promise.all([
        notificationsService.getSettings(),
        notificationsService.list(1, 15),
      ]);
      setNotifSettings(ns);
      setNotifications(nf.items || []);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await authService.updateProfile(profile);
      await loadUser();
      setNotice('Profile saved.');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const { allPassed: isNewPasswordStrong } = evaluatePasswordStrength(pwdForm.new_password);

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (!isNewPasswordStrong) {
      setError({ message: getPasswordPolicyError(pwdForm.new_password) });
      return;
    }
    if (pwdForm.new_password !== pwdForm.confirm_password) {
      setError({ message: 'New passwords do not match.' });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authService.changePassword(pwdForm);
      setPwdForm({ current_password: '', new_password: '', confirm_password: '' });
      setNotice('Password changed and active sessions updated.');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const togglePref = async (key) => {
    if (!notifSettings) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await notificationsService.updateSettings({ [key]: !notifSettings[key] });
      setNotifSettings(updated);
      setNotice('Notification preferences updated.');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleCloseAccount = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await authService.closeAccount(closePwd);
      setUser(null);
      navigate('/login');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingBlock label="Loading account settings..." />;

  return (
    <div className="stack-md">
      <div>
        <h1>Settings & Notifications</h1>
        <p className="muted text-sm">Manage profile details, alert preferences, password security, and account closure.</p>
      </div>

      <ApiAlert error={error} onRetry={loadAll} onNavigate={navigate} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      <div className="grid-2">
        <div className="card stack-md">
          <h2>Profile</h2>
          <form onSubmit={handleSaveProfile} className="stack-sm">
            <div>
              <label htmlFor="prof-first">First name</label>
              <input
                id="prof-first"
                required
                value={profile.first_name}
                onChange={(e) => setProfile({ ...profile, first_name: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="prof-last">Last name</label>
              <input
                id="prof-last"
                required
                value={profile.last_name}
                onChange={(e) => setProfile({ ...profile, last_name: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="prof-phone">Phone (optional)</label>
              <input
                id="prof-phone"
                value={profile.phone}
                onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Save Profile
            </button>
          </form>
        </div>

        <div className="card stack-md">
          <h2>Change Password</h2>
          <form onSubmit={handleChangePassword} className="stack-sm">
            <div>
              <label htmlFor="cur-pwd">Current password</label>
              <input
                id="cur-pwd"
                type="password"
                required
                value={pwdForm.current_password}
                onChange={(e) => setPwdForm({ ...pwdForm, current_password: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="new-pwd">New password (min 8 chars)</label>
              <input
                id="new-pwd"
                type="password"
                minLength={8}
                required
                aria-describedby="settings-password-checklist"
                value={pwdForm.new_password}
                onChange={(e) => setPwdForm({ ...pwdForm, new_password: e.target.value })}
              />
              <PasswordStrengthChecklist id="settings-password-checklist" password={pwdForm.new_password} />
            </div>
            <div>
              <label htmlFor="conf-pwd">Confirm new password</label>
              <input
                id="conf-pwd"
                type="password"
                minLength={8}
                required
                value={pwdForm.confirm_password}
                onChange={(e) => setPwdForm({ ...pwdForm, confirm_password: e.target.value })}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy || !isNewPasswordStrong}>
              Update Password
            </button>
          </form>
        </div>
      </div>

      {notifSettings && (
        <div className="card stack-sm">
          <h2>Notification Preferences</h2>
          <div className="grid-2 text-sm">
            {[
              ['email_enabled', 'Email notifications'],
              ['in_app_enabled', 'In-app notifications'],
              ['salary_alerts', 'Salary credit alerts'],
              ['split_alerts', 'Split execution & payout alerts'],
            ].map(([key, labelText]) => (
              <label key={key} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: 0 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={Boolean(notifSettings[key])}
                  disabled={busy}
                  onChange={() => togglePref(key)}
                />
                <span>{labelText}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="card stack-sm">
        <h2>Recent Notifications</h2>
        {notifications.length === 0 ? (
          <EmptyState title="No notifications yet" description="Account, KYC, salary, and payout notifications appear here." />
        ) : (
          <div className="stack-xs">
            {notifications.map((n) => (
              <div key={n.id} className="row-between text-sm" style={{ borderBottom: '1px solid var(--ps-border)', paddingBottom: '0.5rem' }}>
                <div>
                  <strong>{n.title}</strong>
                  <div className="muted">{n.body}</div>
                  <div className="text-xs muted">{formatUtcDateTime(n.created_at)}</div>
                </div>
                {!n.is_read && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={async () => {
                      await notificationsService.markRead(n.id);
                      await loadAll();
                    }}
                  >
                    Mark Read
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card stack-sm" style={{ borderColor: 'var(--ps-danger)' }}>
        <h2>Close PaySplit Account (FR-25)</h2>
        <p className="muted text-sm">
          Account closure requires a zero balance across Salary Clearing and all Goal Wallets, and no pending or uncertain transfers (`409` if funds remain).
        </p>
        <div>
          <button type="button" className="btn btn-danger" onClick={() => setCloseOpen(true)}>
            Close Account
          </button>
        </div>
      </div>

      <Modal open={closeOpen} title="Confirm Account Closure" onClose={() => setCloseOpen(false)}>
        <form onSubmit={handleCloseAccount} className="stack-md">
          <p className="text-sm">Enter your current password to permanently deactivate your PaySplit account.</p>
          <div>
            <label htmlFor="close-acct-pwd">Current password</label>
            <input
              id="close-acct-pwd"
              type="password"
              required
              value={closePwd}
              onChange={(e) => setClosePwd(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-danger" disabled={busy}>
            {busy ? 'Closing...' : 'Permanently Close Account'}
          </button>
        </form>
      </Modal>
    </div>
  );
}
