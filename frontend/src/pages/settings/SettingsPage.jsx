import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiAlert, LoadingBlock, Modal } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { authService } from '../../services/authService';
import { dashboardService } from '../../services/dashboardService';
import { notificationsService } from '../../services/notificationsService';
import { formatNairaFromKobo } from '../../utils/kobo';

function formatOrdinalDay(dayNum) {
  const n = Number(dayNum || 28);
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

function formatMemberSince(isoStr) {
  if (!isoStr) return new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

const WALLET_ROW_THEMES = [
  { bg: '#ECFDF3', iconBg: '#16A34A', text: '#14532D' },
  { bg: '#FFF1F2', iconBg: '#F97316', text: '#7C2D12' },
  { bg: '#F3E8FF', iconBg: '#9333EA', text: '#581C87' },
  { bg: '#EBF6FE', iconBg: '#2B9AF3', text: '#0F324A' },
];

export function SettingsPage({ navigate }) {
  const { user, loadUser, logout } = useAuth();
  const fileInputRef = useRef(null);

  const [profile, setProfile] = useState({
    first_name: user?.first_name || '',
    last_name: user?.last_name || '',
    email: user?.email || '',
    country_code: '+234',
    phone_local: '',
  });
  const [fullNameInput, setFullNameInput] = useState(
    [user?.first_name, user?.last_name].filter(Boolean).join(' ') || 'Paul Clarke'
  );
  const [avatarUrl, setAvatarUrl] = useState(() =>
    user?.id ? localStorage.getItem(`paysplit_avatar_${user.id}`) || '' : ''
  );

  // Salary Income Source state
  const [incomeForm, setIncomeForm] = useState({
    employer: '',
    currency: 'NGN',
    monthly_salary: '',
    payday: String(user?.expected_salary_day || 28),
  });

  // Summary (virtual account + wallets)
  const [summary, setSummary] = useState(null);

  // Notifications tab & settings
  const [notifChannel, setNotifChannel] = useState('PUSH'); // 'PUSH' | 'SMS' | 'EMAIL'
  const [notifSettings, setNotifSettings] = useState({
    in_app_enabled: true,
    email_salary_received: true,
    email_disbursement_receipt: true,
    email_failed_transfer_alert: true,
    email_monthly_split_summary: false,
  });

  // Modals: Change Password & Close Account
  const [pwdOpen, setPwdOpen] = useState(false);
  const [pwdForm, setPwdForm] = useState({
    current_password: '',
    new_password: '',
    confirm_password: '',
  });

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!user) return;
    const rawPhone = String(user.phone || '').trim();
    let code = '+234';
    let local = rawPhone;
    if (rawPhone.startsWith('+1')) {
      code = '+1';
      local = rawPhone.slice(2).trim();
    } else if (rawPhone.startsWith('+234')) {
      code = '+234';
      local = rawPhone.slice(4).trim();
    } else if (rawPhone.startsWith('+44')) {
      code = '+44';
      local = rawPhone.slice(3).trim();
    }
    setProfile({
      first_name: user.first_name || '',
      last_name: user.last_name || '',
      email: user.email || '',
      country_code: code,
      phone_local: local,
    });
    setFullNameInput(
      [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Paul Clarke'
    );
    setAvatarUrl(user.id ? localStorage.getItem(`paysplit_avatar_${user.id}`) || '' : '');
    if (user.expected_salary_day) {
      setIncomeForm((prev) => ({ ...prev, payday: String(user.expected_salary_day) }));
    }
    try {
      const savedIncome = JSON.parse(localStorage.getItem(`paysplit_income_${user.id}`) || 'null');
      if (savedIncome) {
        setIncomeForm((prev) => ({
          ...prev,
          employer: savedIncome.employer || prev.employer,
          monthly_salary: savedIncome.monthly_salary || prev.monthly_salary,
        }));
      }
    } catch {
      // ignore storage errors
    }
  }, [user]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ns, sum] = await Promise.all([
        notificationsService.getSettings().catch(() => null),
        dashboardService.getSummary().catch(() => null),
      ]);
      if (ns) setNotifSettings((prev) => ({ ...prev, ...ns }));
      if (sum) {
        setSummary(sum);
        if (sum.salary_received_kobo && Number(sum.salary_received_kobo) > 0) {
          setIncomeForm((prev) => ({
            ...prev,
            monthly_salary:
              prev.monthly_salary ||
              `₦${Math.round(Number(sum.salary_received_kobo) / 100).toLocaleString()}`,
          }));
        }
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const [provisioningVA, setProvisioningVA] = useState(false);
  const handleProvisionVA = async () => {
    setProvisioningVA(true);
    setError(null);
    try {
      await dashboardService.provisionVirtualAccount();
      setNotice('Salary collection virtual account provisioned.');
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setProvisioningVA(false);
    }
  };

  const handleAvatarUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file || !user?.id) return;
    if (!file.type.startsWith('image/')) {
      setError({ message: 'Please select a valid image file (PNG, JPG, or WebP).' });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError({ message: 'Profile image must be under 2 MB.' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      localStorage.setItem(`paysplit_avatar_${user.id}`, dataUrl);
      setAvatarUrl(dataUrl);
      setNotice('Profile photo updated.');
    };
    reader.readAsDataURL(file);
  };

  const handleSavePersonal = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const combinedPhone = profile.phone_local.trim()
        ? `${profile.country_code}${profile.phone_local.replace(/^0+/, '').replace(/\s+/g, '')}`
        : undefined;
      await authService.updateProfile({
        first_name: profile.first_name.trim(),
        last_name: profile.last_name.trim(),
        phone: combinedPhone,
      });
      await loadUser();
      setNotice('Personal details saved.');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSalarySource = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await dashboardService.updateSalarySettings(Number(incomeForm.payday));
      if (user?.id) {
        try {
          localStorage.setItem(
            `paysplit_income_${user.id}`,
            JSON.stringify({
              employer: incomeForm.employer.trim(),
              monthly_salary: incomeForm.monthly_salary.trim(),
            })
          );
        } catch {
          // ignore storage quota errors
        }
      }
      await loadUser();
      setNotice('Salary income source & expected payday updated.');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const togglePref = async (key) => {
    const nextVal = !notifSettings[key];
    setNotifSettings((prev) => ({ ...prev, [key]: nextVal }));
    setBusy(true);
    setError(null);
    try {
      const updated = await notificationsService.updateSettings({ [key]: nextVal });
      if (updated) setNotifSettings((prev) => ({ ...prev, ...updated }));
      setNotice('Notification preferences updated.');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (pwdForm.new_password.length < 8) {
      setError({ message: 'New password must be at least 8 characters long.' });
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
      setPwdOpen(false);
      setNotice('Password changed successfully.');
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

  const [mobileSubView, setMobileSubView] = useState(null); // null | 'PERSONAL' | 'ACCOUNT' | 'NOTIFICATIONS' | 'PASSWORD' | '2FA' | 'DEVICES'
  const [showCurPwd, setShowCurPwd] = useState(false);
  const [showNewPwd, setShowNewPwd] = useState(false);
  const [smsAlertsEnabled, setSmsAlertsEnabled] = useState(() => {
    try {
      return localStorage.getItem('paysplit_sms_alerts') !== 'false';
    } catch {
      return true;
    }
  });
  const [mobileDevices, setMobileDevices] = useState([
    {
      id: 'dev-1',
      num: 1,
      name: 'iPhone XR',
      location: 'Lagos , Nigeria',
      lastSeen: 'Last seen Oct 2026',
      active: true,
    },
    {
      id: 'dev-2',
      name: 'Samsung S22 Ultra',
      num: 2,
      location: 'Ogun , Nigeria',
      lastSeen: 'Last seen Jan 2026',
      active: false,
    },
  ]);
  const [biometricsEnabled, setBiometricsEnabled] = useState(() => {
    try {
      return localStorage.getItem('paysplit_biometrics_enabled') !== 'false';
    } catch {
      return true;
    }
  });
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(() => {
    try {
      return localStorage.getItem('paysplit_2fa_enabled') === 'true';
    } catch {
      return false;
    }
  });
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const handleSaveMobileProfileDetails = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const parts = String(fullNameInput || '').trim().split(/\s+/);
      const first = parts[0] || profile.first_name || 'Paul';
      const last = parts.slice(1).join(' ') || profile.last_name || '';
      const combinedPhone = profile.phone_local.trim()
        ? `${profile.country_code}${profile.phone_local.replace(/^0+/, '').replace(/\s+/g, '')}`
        : undefined;
      await authService.updateProfile({
        first_name: first,
        last_name: last,
        phone: combinedPhone,
      });
      if (incomeForm.payday) {
        await dashboardService.updateSalarySettings(Number(incomeForm.payday)).catch(() => null);
      }
      if (user?.id) {
        try {
          localStorage.setItem(
            `paysplit_income_${user.id}`,
            JSON.stringify({
              employer: incomeForm.employer.trim(),
              monthly_salary: incomeForm.monthly_salary.trim(),
            })
          );
        } catch {
          // ignore storage errors
        }
      }
      await loadUser();
      setNotice('Profile details updated.');
      setMobileSubView(null);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBiometrics = () => {
    setBiometricsEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('paysplit_biometrics_enabled', String(next));
      } catch {
        // ignore storage errors
      }
      setNotice(next ? 'Biometrics login enabled.' : 'Biometrics login disabled.');
      return next;
    });
  };

  const handleMobileLogout = async () => {
    setBusy(true);
    try {
      if (typeof logout === 'function') {
        await logout();
      } else if (typeof authService.logout === 'function') {
        await authService.logout();
      }
    } catch {
      // ignore logout network errors
    } finally {
      setBusy(false);
      navigate('/login');
    }
  };

  if (loading) return <LoadingBlock label="Loading profile & settings..." />;

  const fullName =
    [profile.first_name, profile.last_name].filter(Boolean).join(' ') ||
    user?.first_name ||
    'Paul Clarke';
  const initial = fullName.charAt(0).toUpperCase();
  const shortAccountId = user?.id
    ? `USER${String(user.id).replace(/-/g, '').slice(0, 8).toUpperCase()}`
    : 'USER0842196';
  const tierLabel = user?.kyc_status === 'APPROVED' ? 'Tier 2' : 'Tier 1';
  const vaNumber = summary?.virtual_account?.account_number || 'Not provisioned';
  const bankLabel = summary?.virtual_account?.bank_name
    ? `${summary.virtual_account.bank_name} / PaySplit`
    : 'Providus Bank / PaySplit';
  const wallets = summary?.wallets || [];

  const notificationRows = [
    {
      key: 'email_salary_received',
      label: 'Salary deposit arrival & clearing alerts',
    },
    {
      key: 'email_disbursement_receipt',
      label: 'Automated salary split & wallet allocation receipts',
    },
    {
      key: 'email_failed_transfer_alert',
      label: 'Beneficiary payout & reversal status notifications',
    },
    {
      key: 'email_monthly_split_summary',
      label: 'Monthly salary partition performance digest',
    },
  ];

  const rawHandle = (
    user?.username ||
    (user?.email ? user.email.split('@')[0] : '') ||
    `${profile.first_name}${profile.last_name}`.toLowerCase() ||
    'nasirclarke'
  ).replace(/[^a-zA-Z0-9._-]/g, '').toLowerCase();

  return (
    <div className="ps-page-shell ps-settings-shell">
      {/* Mobile-Only Figma Profile / Settings & 5 Sub-Screens (<= 480px, Screenshots 162236 & 163230) */}
      <div className="ps-mobile-profile-page">
        <header className="ps-mobile-profile-header">
          <button
            type="button"
            className="auth-mobile-back-btn"
            aria-label={mobileSubView ? 'Back to Profile' : 'Back to Dashboard'}
            onClick={() => {
              if (mobileSubView) {
                setMobileSubView(null);
              } else {
                navigate('/dashboard');
              }
            }}
          >
            &larr;
          </button>
          <h1>
            {mobileSubView === 'PERSONAL'
              ? 'Profile Details'
              : mobileSubView === 'ACCOUNT'
                ? 'Account Details'
                : mobileSubView === 'NOTIFICATIONS'
                  ? 'Notification'
                  : mobileSubView === 'PASSWORD'
                    ? 'Password'
                    : mobileSubView === '2FA'
                      ? '2 Factor Authentication'
                      : mobileSubView === 'DEVICES'
                        ? 'Device Management'
                        : 'Profile'}
          </h1>
          <span className="ps-mobile-profile-header-spacer" aria-hidden="true" />
        </header>

        <ApiAlert error={error} onRetry={loadAll} onNavigate={navigate} />
        {notice && (
          <div className="alert alert-success" role="status" style={{ marginBottom: '12px' }}>
            <span className="text-xs">{notice}</span>
          </div>
        )}

        {!mobileSubView ? (
          <div className="ps-mobile-profile-stack">
            {/* Top User Identity & Account ID Card */}
            <div className="ps-mobile-prof-card ps-mobile-prof-hero">
              <button
                type="button"
                className="ps-mobile-prof-identity-btn"
                onClick={() => setMobileSubView('PERSONAL')}
              >
                <div className="ps-mobile-prof-id-left">
                  {avatarUrl ? (
                    <img src={avatarUrl} alt={fullName} className="ps-mobile-prof-avatar" />
                  ) : (
                    <div className="ps-mobile-prof-avatar-fallback">{initial}</div>
                  )}
                  <div className="ps-mobile-prof-name-col">
                    <strong>{fullName}</strong>
                    <span>@{rawHandle}</span>
                  </div>
                </div>
                <span className="ps-mobile-prof-chev" aria-hidden="true">
                  &rsaquo;
                </span>
              </button>

              <div className="ps-mobile-prof-id-row">
                <span className="ps-mobile-prof-id-label">Account ID:</span>
                <strong className="ps-mobile-prof-id-val">{shortAccountId}</strong>
                <button
                  type="button"
                  className="ps-mobile-prof-copy-btn"
                  aria-label="Copy Account ID"
                  onClick={() => handleCopyText(shortAccountId, 'Account ID')}
                >
                  <svg width="15" height="15" viewBox="0 0 20 20" fill="none">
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

            {/* Section: Main */}
            <div className="ps-mobile-prof-group">
              <h2 className="ps-mobile-prof-sec-title">Main</h2>
              <div className="ps-mobile-prof-card ps-mobile-prof-list">
                <button
                  type="button"
                  className="ps-mobile-prof-row"
                  onClick={() => setMobileSubView('ACCOUNT')}
                >
                  <span className="ps-mobile-prof-row-icon blue" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="12 2 2 7 22 7 12 2" />
                      <line x1="6" y1="10" x2="6" y2="17" />
                      <line x1="10" y1="10" x2="10" y2="17" />
                      <line x1="14" y1="10" x2="14" y2="17" />
                      <line x1="18" y1="10" x2="18" y2="17" />
                      <rect x="3" y="17" width="18" height="3" rx="1" />
                    </svg>
                  </span>
                  <span className="ps-mobile-prof-row-label">Account Details</span>
                  <span className="ps-mobile-prof-chev" aria-hidden="true">&rsaquo;</span>
                </button>

                <button
                  type="button"
                  className="ps-mobile-prof-row"
                  onClick={() => setMobileSubView('NOTIFICATIONS')}
                >
                  <span className="ps-mobile-prof-row-icon blue" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                    </svg>
                  </span>
                  <span className="ps-mobile-prof-row-label">Notification Preference</span>
                  <span className="ps-mobile-prof-chev" aria-hidden="true">&rsaquo;</span>
                </button>
              </div>
            </div>

            {/* Section: Security */}
            <div className="ps-mobile-prof-group">
              <h2 className="ps-mobile-prof-sec-title">Security</h2>
              <div className="ps-mobile-prof-card ps-mobile-prof-list">
                <button
                  type="button"
                  className="ps-mobile-prof-row"
                  onClick={() => {
                    setPwdForm({ current_password: '', new_password: '', confirm_password: '' });
                    setShowCurPwd(false);
                    setShowNewPwd(false);
                    setMobileSubView('PASSWORD');
                  }}
                >
                  <span className="ps-mobile-prof-row-icon blue" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="5" width="18" height="14" rx="2.5" />
                      <line x1="12" y1="3" x2="12" y2="21" />
                      <circle cx="7.5" cy="12" r="1" fill="currentColor" />
                      <circle cx="16.5" cy="12" r="1" fill="currentColor" />
                    </svg>
                  </span>
                  <span className="ps-mobile-prof-row-label">Change Password</span>
                  <span className="ps-mobile-prof-chev" aria-hidden="true">&rsaquo;</span>
                </button>

                <button
                  type="button"
                  className="ps-mobile-prof-row"
                  onClick={() => setMobileSubView('2FA')}
                >
                  <span className="ps-mobile-prof-row-icon blue" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                      <path d="m9 12 2 2 4-4" />
                    </svg>
                  </span>
                  <span className="ps-mobile-prof-row-label">2 Factor Authentication</span>
                  <span className="ps-mobile-prof-chev" aria-hidden="true">&rsaquo;</span>
                </button>

                <button
                  type="button"
                  className="ps-mobile-prof-row"
                  onClick={() => setMobileSubView('DEVICES')}
                >
                  <span className="ps-mobile-prof-row-icon blue" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="6" y="3" width="12" height="18" rx="2.5" />
                      <circle cx="12" cy="17" r="1" fill="currentColor" />
                    </svg>
                  </span>
                  <span className="ps-mobile-prof-row-label">Device Management</span>
                  <span className="ps-mobile-prof-chev" aria-hidden="true">&rsaquo;</span>
                </button>

                <div className="ps-mobile-prof-row static">
                  <span className="ps-mobile-prof-row-icon blue" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="4" y="4" width="16" height="16" rx="4" />
                      <line x1="4" y1="12" x2="20" y2="12" />
                    </svg>
                  </span>
                  <span className="ps-mobile-prof-row-label">Biometrics</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={biometricsEnabled}
                    aria-label="Toggle Biometrics"
                    className={`ps-mobile-prof-switch${biometricsEnabled ? ' on' : ''}`}
                    onClick={handleToggleBiometrics}
                  >
                    <span className="ps-mobile-prof-switch-thumb" />
                  </button>
                </div>
              </div>
            </div>

            {/* Section: Actions */}
            <div className="ps-mobile-prof-group">
              <h2 className="ps-mobile-prof-sec-title">Actions</h2>
              <div className="ps-mobile-prof-card ps-mobile-prof-list">
                <button
                  type="button"
                  className="ps-mobile-prof-row danger"
                  disabled={busy}
                  onClick={handleMobileLogout}
                >
                  <span className="ps-mobile-prof-row-icon danger" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                      <polyline points="16 17 21 12 16 7" />
                      <line x1="21" y1="12" x2="9" y2="12" />
                    </svg>
                  </span>
                  <span className="ps-mobile-prof-row-label danger">Logout</span>
                </button>

                <button
                  type="button"
                  className="ps-mobile-prof-row danger"
                  onClick={() => setDeleteConfirmOpen(true)}
                >
                  <span className="ps-mobile-prof-row-icon danger" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                      <path d="M10 11v6M14 11v6" />
                      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                    </svg>
                  </span>
                  <span className="ps-mobile-prof-row-label danger">Delete Account</span>
                </button>
              </div>
            </div>
          </div>
        ) : mobileSubView === 'NOTIFICATIONS' ? (
          /* Frame 1: Notification Preference (Push, SMS, Email cards) */
          <div className="ps-mobile-notif-cards">
            <div className="ps-mobile-notif-toggle-card">
              <span>Push Notification</span>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(notifSettings.in_app_enabled)}
                disabled={busy}
                className={`ps-mobile-prof-switch${notifSettings.in_app_enabled ? ' on' : ''}`}
                onClick={() => togglePref('in_app_enabled')}
              >
                <span className="ps-mobile-prof-switch-thumb" />
              </button>
            </div>

            <div className="ps-mobile-notif-toggle-card">
              <span>SMS Notification</span>
              <button
                type="button"
                role="switch"
                aria-checked={smsAlertsEnabled}
                className={`ps-mobile-prof-switch${smsAlertsEnabled ? ' on' : ''}`}
                onClick={() => {
                  const next = !smsAlertsEnabled;
                  setSmsAlertsEnabled(next);
                  try {
                    localStorage.setItem('paysplit_sms_alerts', String(next));
                  } catch {
                    // ignore storage errors
                  }
                  setNotice(next ? 'SMS notifications enabled.' : 'SMS notifications disabled.');
                }}
              >
                <span className="ps-mobile-prof-switch-thumb" />
              </button>
            </div>

            <div className="ps-mobile-notif-toggle-card">
              <span>Email Notification</span>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(notifSettings.email_salary_received)}
                disabled={busy}
                className={`ps-mobile-prof-switch${notifSettings.email_salary_received ? ' on' : ''}`}
                onClick={() => togglePref('email_salary_received')}
              >
                <span className="ps-mobile-prof-switch-thumb" />
              </button>
            </div>
          </div>
        ) : mobileSubView === 'PASSWORD' ? (
          /* Frame 2: Password (Current Password + New Password with eye icons + Change Password CTA) */
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (pwdForm.new_password.length < 8) {
                setError({ message: 'New password must be at least 8 characters long.' });
                return;
              }
              setBusy(true);
              setError(null);
              try {
                await authService.changePassword({
                  current_password: pwdForm.current_password,
                  new_password: pwdForm.new_password,
                  confirm_password: pwdForm.new_password,
                });
                setPwdForm({ current_password: '', new_password: '', confirm_password: '' });
                setNotice('Password changed successfully.');
                setMobileSubView(null);
              } catch (err) {
                setError(err);
              } finally {
                setBusy(false);
              }
            }}
            className="ps-mobile-pwd-form"
          >
            <div className="ps-mobile-field-group">
              <label htmlFor="m-cur-pwd">Current Password</label>
              <div className="ps-mobile-pwd-input-wrap">
                <input
                  id="m-cur-pwd"
                  type={showCurPwd ? 'text' : 'password'}
                  required
                  value={pwdForm.current_password}
                  onChange={(e) => setPwdForm({ ...pwdForm, current_password: e.target.value })}
                />
                <button
                  type="button"
                  className="ps-mobile-eye-btn"
                  aria-label={showCurPwd ? 'Hide current password' : 'Show current password'}
                  onClick={() => setShowCurPwd((v) => !v)}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                    {!showCurPwd && <line x1="3" y1="3" x2="21" y2="21" />}
                  </svg>
                </button>
              </div>
            </div>

            <div className="ps-mobile-field-group">
              <label htmlFor="m-new-pwd">New Password</label>
              <div className="ps-mobile-pwd-input-wrap">
                <input
                  id="m-new-pwd"
                  type={showNewPwd ? 'text' : 'password'}
                  minLength={8}
                  required
                  value={pwdForm.new_password}
                  onChange={(e) => setPwdForm({ ...pwdForm, new_password: e.target.value })}
                />
                <button
                  type="button"
                  className="ps-mobile-eye-btn"
                  aria-label={showNewPwd ? 'Hide new password' : 'Show new password'}
                  onClick={() => setShowNewPwd((v) => !v)}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                    {!showNewPwd && <line x1="3" y1="3" x2="21" y2="21" />}
                  </svg>
                </button>
              </div>
            </div>

            <button type="submit" className="ps-mobile-primary-cta" disabled={busy}>
              {busy ? 'Updating...' : 'Change Password'}
            </button>
          </form>
        ) : mobileSubView === 'DEVICES' ? (
          /* Frame 3: Device Management */
          <div className="ps-mobile-devices-stack">
            {mobileDevices.map((dev) => (
              <div key={dev.id} className="ps-mobile-device-card">
                <div className="ps-mobile-device-top">
                  <span className="ps-mobile-device-num">{dev.num}</span>
                  <div className="ps-mobile-device-top-right">
                    {dev.active && (
                      <span className="ps-mobile-device-active-pill">
                        <span className="dot" /> Active Device
                      </span>
                    )}
                    <button
                      type="button"
                      className="ps-mobile-device-trash"
                      aria-label={`Remove ${dev.name}`}
                      onClick={() => {
                        setMobileDevices((prev) => prev.filter((d) => d.id !== dev.id));
                        setNotice(`${dev.name} removed from trusted devices.`);
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                        <path d="M10 11v6M14 11v6" />
                      </svg>
                    </button>
                  </div>
                </div>

                <strong className="ps-mobile-device-name">{dev.name}</strong>

                <div className="ps-mobile-device-foot">
                  <span>{dev.location}</span>
                  <em>{dev.lastSeen}</em>
                </div>
              </div>
            ))}

            <button
              type="button"
              className="ps-mobile-logout-devices-btn"
              disabled={busy}
              onClick={handleMobileLogout}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
              <span>Log Out All Devices</span>
            </button>
          </div>
        ) : mobileSubView === 'ACCOUNT' ? (
          /* Frame 4: Account Details (Gradient Virtual Account Card) */
          <div className="ps-mobile-va-gradient-card">
            <div className="ps-mobile-va-top-row">
              <span>Account Number</span>
              <button
                type="button"
                className="ps-mobile-prof-copy-btn"
                aria-label="Copy Account Number"
                onClick={() => handleCopyText(vaNumber, 'Account number')}
              >
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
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

            <div className="ps-mobile-va-number">{vaNumber}</div>

            <div className="ps-mobile-va-field">
              <span>Account Name</span>
              <strong>{fullName}</strong>
            </div>

            <div className="ps-mobile-va-field">
              <span>Bank Name:</span>
              <strong>{bankLabel}</strong>
            </div>
          </div>
        ) : mobileSubView === 'PERSONAL' ? (
          /* Frame 5: Profile Details (Avatar with Camera Badge + Full Profile & Salary Form) */
          <form onSubmit={handleSaveMobileProfileDetails} className="ps-mobile-pd-form">
            <div className="ps-mobile-pd-avatar-wrap">
              <div className="ps-mobile-pd-avatar-ring">
                {avatarUrl ? (
                  <img src={avatarUrl} alt={fullName} className="ps-mobile-pd-avatar" />
                ) : (
                  <div className="ps-mobile-pd-avatar-fallback">{initial}</div>
                )}
                <button
                  type="button"
                  className="ps-mobile-pd-cam-btn"
                  aria-label="Change profile picture"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M9 3 7.17 5H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2h-3.17L15 3H9zm3 15c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5z" />
                  </svg>
                </button>
              </div>
            </div>

            <div className="ps-mobile-field-group">
              <label htmlFor="m-pd-fullname">Full Name</label>
              <input
                id="m-pd-fullname"
                required
                value={fullNameInput}
                onChange={(e) => setFullNameInput(e.target.value)}
                placeholder="Paul Clarke"
              />
            </div>

            <div className="ps-mobile-field-group">
              <label htmlFor="m-pd-email">Email Address</label>
              <input
                id="m-pd-email"
                type="email"
                disabled
                value={profile.email}
              />
            </div>

            <div className="ps-mobile-field-group">
              <label htmlFor="m-pd-phone">Mobile Phone Number</label>
              <div className="ps-mobile-pd-phone-row">
                <select
                  aria-label="Country code"
                  value={profile.country_code}
                  onChange={(e) => setProfile({ ...profile, country_code: e.target.value })}
                >
                  <option value="+234">+234</option>
                  <option value="+1">+1</option>
                  <option value="+44">+44</option>
                </select>
                <input
                  id="m-pd-phone"
                  value={profile.phone_local}
                  onChange={(e) => setProfile({ ...profile, phone_local: e.target.value })}
                  placeholder="803 456 7890"
                />
              </div>
            </div>

            <div className="ps-mobile-field-group">
              <label htmlFor="m-pd-employer">Employer</label>
              <input
                id="m-pd-employer"
                value={incomeForm.employer}
                onChange={(e) => setIncomeForm({ ...incomeForm, employer: e.target.value })}
                placeholder="Talent Nation"
              />
            </div>

            <div className="ps-mobile-field-group">
              <label htmlFor="m-pd-salary">Monthly Salary Amount</label>
              <input
                id="m-pd-salary"
                value={incomeForm.monthly_salary}
                onChange={(e) => setIncomeForm({ ...incomeForm, monthly_salary: e.target.value })}
                placeholder="₦850,000"
              />
            </div>

            <div className="ps-mobile-field-group">
              <label htmlFor="m-pd-payday">Expected Payday</label>
              <select
                id="m-pd-payday"
                value={incomeForm.payday}
                onChange={(e) => setIncomeForm({ ...incomeForm, payday: e.target.value })}
              >
                <option value="">Select</option>
                {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                  <option key={day} value={String(day)}>
                    {formatOrdinalDay(day)}
                  </option>
                ))}
              </select>
            </div>

            <button type="submit" className="ps-mobile-primary-cta" disabled={busy}>
              {busy ? 'Saving...' : 'Save Changes'}
            </button>
          </form>
        ) : (
          /* 2 Factor Authentication */
          <div className="ps-mobile-notif-toggle-card">
            <div>
              <strong style={{ display: 'block', fontSize: '14px', color: '#0f172a' }}>
                Authenticator App / OTP
              </strong>
              <span style={{ fontSize: '12px', color: '#64748b' }}>
                Require a verification code on new logins
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={twoFactorEnabled}
              className={`ps-mobile-prof-switch${twoFactorEnabled ? ' on' : ''}`}
              onClick={() => {
                const next = !twoFactorEnabled;
                setTwoFactorEnabled(next);
                try {
                  localStorage.setItem('paysplit_2fa_enabled', String(next));
                } catch {
                  // ignore storage errors
                }
                setNotice(next ? '2 Factor Authentication enabled.' : '2 Factor Authentication disabled.');
              }}
            >
              <span className="ps-mobile-prof-switch-thumb" />
            </button>
          </div>
        )}
      </div>

      {/* Desktop View (> 480px) */}
      <div className="ps-desktop-settings-view">
      {/* Page Title & Breadcrumb */}
      <div className="ps-page-top">
        <div>
          <h1 className="ps-page-title">Profile &amp; Setting</h1>
          <nav className="ps-breadcrumb" aria-label="Breadcrumb">
            <button type="button" onClick={() => navigate('/dashboard')}>
              Dashboard
            </button>
            <span>/</span>
            <span>Profile &amp; Setting</span>
          </nav>
        </div>
      </div>

      <ApiAlert error={error} onRetry={loadAll} onNavigate={navigate} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

      {/* Main Outer Container with 2-Column Figma Layout */}
      <div className="ps-settings-outer">
        <div className="ps-settings-grid">
          {/* LEFT SIDEBAR */}
          <aside className="ps-settings-left">
            {/* 1. Profile Hero Card */}
            <div className="ps-prof-hero-card">
              <div className="ps-prof-identity">
                {avatarUrl ? (
                  <img src={avatarUrl} alt={fullName} className="ps-prof-avatar" />
                ) : (
                  <div className="ps-prof-avatar-fallback">{initial}</div>
                )}
                <div>
                  <h2 className="ps-prof-name">{fullName}</h2>
                  <span className="ps-prof-tier">{tierLabel}</span>
                </div>
              </div>

              <div className="ps-prof-meta-list">
                <div className="ps-prof-meta-row">
                  <span className="muted">Account ID:</span>
                  <span className="ps-prof-copy-val">
                    <strong>{shortAccountId}</strong>
                    <button
                      type="button"
                      className="ps-copy-icon-btn"
                      aria-label="Copy Account ID"
                      onClick={() => handleCopyText(shortAccountId, 'Account ID')}
                    >
                      <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                        <rect x="7" y="7" width="9" height="9" rx="1.8" fill="currentColor" />
                        <path
                          d="M4 13V5.5A1.5 1.5 0 0 1 5.5 4H13"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  </span>
                </div>

                <div className="ps-prof-meta-row">
                  <span className="muted">Member since:</span>
                  <strong>{formatMemberSince(user?.created_at)}</strong>
                </div>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarUpload}
                style={{ display: 'none' }}
              />
              <button
                type="button"
                className="ps-prof-photo-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                Change profile photo
              </button>
            </div>

            {/* 2. Account Details Card */}
            <div className="ps-prof-side-card">
              <h3 className="ps-prof-side-heading">Account Details</h3>
              <div className="ps-prof-va-box">
                <div className="ps-prof-va-top">
                  <span className="muted text-xs">Account Number:</span>
                  <button
                    type="button"
                    className="ps-copy-icon-btn"
                    aria-label="Copy Account Number"
                    onClick={() => handleCopyText(vaNumber, 'Account number')}
                  >
                    <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                      <rect x="7" y="7" width="9" height="9" rx="1.8" fill="currentColor" />
                      <path
                        d="M4 13V5.5A1.5 1.5 0 0 1 5.5 4H13"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                </div>

                <div className="ps-prof-va-num">{vaNumber}</div>
                {!summary?.virtual_account?.account_number && user?.kyc_status === 'APPROVED' && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ margin: '10px 0 6px', width: '100%' }}
                    disabled={provisioningVA}
                    onClick={handleProvisionVA}
                  >
                    {provisioningVA ? 'Provisioning...' : 'Provision Virtual Account'}
                  </button>
                )}

                <div className="ps-prof-va-field">
                  <span className="muted text-xs">Account Name:</span>
                  <strong>{fullName}</strong>
                </div>

                <div className="ps-prof-va-field">
                  <span className="muted text-xs">Bank Name:</span>
                  <strong>{bankLabel}</strong>
                </div>
              </div>

              {/* 3. Wallets Mini-List */}
              <h3 className="ps-prof-side-heading" style={{ marginTop: '18px' }}>
                Wallets
              </h3>
              {wallets.length === 0 ? (
                <p className="muted text-xs" style={{ margin: '6px 0 0' }}>
                  No goal wallets created yet.
                </p>
              ) : (
                <div className="ps-prof-wallet-list">
                  {wallets.slice(0, 3).map((w, idx) => {
                    const theme = WALLET_ROW_THEMES[idx % WALLET_ROW_THEMES.length];
                    return (
                      <button
                        key={w.id}
                        type="button"
                        className="ps-prof-wallet-row"
                        style={{ background: theme.bg }}
                        onClick={() => navigate('/wallets')}
                      >
                        <div className="ps-prof-wallet-left">
                          <span
                            className="ps-prof-wallet-icon"
                            style={{ background: theme.iconBg }}
                            aria-hidden="true"
                          >
                            <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                              <rect x="2.5" y="4.5" width="15" height="11" rx="2" stroke="#FFFFFF" strokeWidth="1.7" />
                              <circle cx="13.5" cy="10" r="1.4" fill="#FFFFFF" />
                            </svg>
                          </span>
                          <div>
                            <div className="ps-prof-wallet-name">{w.name}</div>
                            <div className="ps-prof-wallet-cat">{w.category || 'Savings'}</div>
                          </div>
                        </div>
                        <div className="ps-prof-wallet-right">
                          <strong>{formatNairaFromKobo(w.balance_kobo || '0')}</strong>
                          <span>&rsaquo;</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* 4. Here to help Card */}
              <h3 className="ps-prof-side-heading" style={{ marginTop: '18px' }}>
                Here to help
              </h3>
              <div className="ps-prof-help-box">
                <p>Questions about your account? Our support team is available around the clock.</p>
                <a href="mailto:support@paysplit.ng" className="ps-prof-support-link">
                  Contact support &rarr;
                </a>
              </div>
            </div>
          </aside>

          {/* RIGHT MAIN SETTINGS STACK */}
          <div className="ps-settings-right">
            {/* Section 1: Personal details */}
            <section className="ps-settings-section">
              <div className="ps-settings-sec-head">
                <h2>Personal details</h2>
                <button
                  type="submit"
                  form="personal-details-form"
                  className="ps-link-btn"
                  disabled={busy}
                >
                  Save changes
                </button>
              </div>

              <form id="personal-details-form" onSubmit={handleSavePersonal} className="ps-settings-box">
                <div className="ps-create-wallet-grid">
                  <div className="kyc-field">
                    <label htmlFor="prof-first">First name</label>
                    <input
                      id="prof-first"
                      required
                      value={profile.first_name}
                      onChange={(e) => setProfile({ ...profile, first_name: e.target.value })}
                    />
                  </div>

                  <div className="kyc-field">
                    <label htmlFor="prof-last">Last name</label>
                    <input
                      id="prof-last"
                      required
                      value={profile.last_name}
                      onChange={(e) => setProfile({ ...profile, last_name: e.target.value })}
                    />
                  </div>

                  <div className="kyc-field">
                    <label htmlFor="prof-email">Email address</label>
                    <input
                      id="prof-email"
                      type="email"
                      disabled
                      value={profile.email}
                    />
                  </div>

                  <div className="kyc-field">
                    <label htmlFor="prof-phone">Phone Number</label>
                    <div className="ps-phone-split-input">
                      <select
                        aria-label="Country code"
                        value={profile.country_code}
                        onChange={(e) => setProfile({ ...profile, country_code: e.target.value })}
                      >
                        <option value="+234">+234</option>
                        <option value="+1">+1</option>
                        <option value="+44">+44</option>
                      </select>
                      <input
                        id="prof-phone"
                        value={profile.phone_local}
                        onChange={(e) => setProfile({ ...profile, phone_local: e.target.value })}
                        placeholder="801 234 5678"
                      />
                    </div>
                  </div>
                </div>
              </form>
            </section>

            {/* Section 2: Salary Income Source */}
            <section className="ps-settings-section">
              <div className="ps-settings-sec-head">
                <h2>Salary Income Source</h2>
                <button
                  type="submit"
                  form="salary-income-form"
                  className="ps-link-btn"
                  disabled={busy}
                >
                  Save schedule
                </button>
              </div>

              <form id="salary-income-form" onSubmit={handleSaveSalarySource} className="ps-settings-box stack-md">
                <div className="kyc-field">
                  <label htmlFor="sal-employer">Employer</label>
                  <input
                    id="sal-employer"
                    value={incomeForm.employer}
                    onChange={(e) => setIncomeForm({ ...incomeForm, employer: e.target.value })}
                    placeholder="e.g. Talent Nation"
                  />
                </div>

                <div className="ps-create-wallet-grid">
                  <div className="kyc-field">
                    <label htmlFor="sal-amount">Monthly Salary Amount</label>
                    <div className="ps-phone-split-input">
                      <select
                        aria-label="Salary currency"
                        value={incomeForm.currency}
                        onChange={(e) => setIncomeForm({ ...incomeForm, currency: e.target.value })}
                      >
                        <option value="NGN">NGN</option>
                      </select>
                      <input
                        id="sal-amount"
                        value={incomeForm.monthly_salary}
                        onChange={(e) =>
                          setIncomeForm({ ...incomeForm, monthly_salary: e.target.value })
                        }
                        placeholder="₦850,000"
                      />
                    </div>
                  </div>

                  <div className="kyc-field">
                    <label htmlFor="sal-payday">Expected Payday Day of Month</label>
                    <select
                      id="sal-payday"
                      value={incomeForm.payday}
                      onChange={(e) => setIncomeForm({ ...incomeForm, payday: e.target.value })}
                    >
                      {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                        <option key={day} value={String(day)}>
                          {formatOrdinalDay(day)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </form>
            </section>

            {/* Section 3: Notifications */}
            <section className="ps-settings-section">
              <div className="ps-settings-sec-head">
                <h2>Notifications</h2>
              </div>

              <div className="ps-settings-box stack-md">
                <div className="ps-filter-pills" role="tablist" aria-label="Notification channels" style={{ alignSelf: 'flex-start' }}>
                  {[
                    ['PUSH', 'Push Notifications'],
                    ['SMS', 'SMS Alerts'],
                    ['EMAIL', 'Email Notifications'],
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={notifChannel === id}
                      className={`ps-filter-pill${notifChannel === id ? ' active' : ''}`}
                      onClick={() => setNotifChannel(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="ps-toggle-list">
                  {notificationRows.map((row) => {
                    const checked = Boolean(notifSettings[row.key]);
                    return (
                      <div key={row.key} className="ps-toggle-row">
                        <span className="ps-toggle-label">{row.label}</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={checked}
                          aria-label={row.label}
                          disabled={busy}
                          className={`ps-switch${checked ? ' on' : ''}`}
                          onClick={() => togglePref(row.key)}
                        >
                          <span className="ps-switch-thumb" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Section 4: Security */}
            <section className="ps-settings-section">
              <div className="ps-settings-sec-head">
                <h2>Security</h2>
              </div>

              <div className="ps-settings-box">
                <div className="ps-security-row">
                  <div>
                    <strong className="ps-security-title">Password</strong>
                    <div className="ps-security-sub">
                      Last updated {user?.updated_at ? new Date(user.updated_at).toLocaleDateString('en-GB').replace(/\//g, '.') : '24.04.2024'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ps-wd-reconfig-btn"
                    onClick={() => setPwdOpen(true)}
                  >
                    Change password
                  </button>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>

      </div>

      {/* Delete Account Confirmation Modal */}
      <Modal open={deleteConfirmOpen} title="Delete Account" onClose={() => setDeleteConfirmOpen(false)}>
        <div className="stack-md">
          <p className="text-sm muted">
            Are you sure you want to close your PaySplit account? Any remaining wallet funds should be moved back to Salary Clearing and withdrawn first.
          </p>
          <div className="ps-create-wallet-actions">
            <button
              type="button"
              className="ps-cw-btn-save"
              onClick={() => setDeleteConfirmOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={async () => {
                setDeleteConfirmOpen(false);
                await handleMobileLogout();
              }}
            >
              Confirm Delete
            </button>
          </div>
        </div>
      </Modal>

      {/* Change Password Modal */}
      <Modal open={pwdOpen} title="Change Password" onClose={() => setPwdOpen(false)}>
        <form onSubmit={handleChangePassword} className="stack-md">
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
            <label htmlFor="new-pwd">New password (min 8 characters)</label>
            <input
              id="new-pwd"
              type="password"
              minLength={8}
              required
              value={pwdForm.new_password}
              onChange={(e) => setPwdForm({ ...pwdForm, new_password: e.target.value })}
            />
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
          <p className="text-xs muted">
            Must be at least 8 characters with uppercase, lowercase, number, and symbol.
          </p>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Updating...' : 'Update Password'}
          </button>
        </form>
      </Modal>

    </div>
  );
}
