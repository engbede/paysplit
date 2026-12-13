import { useEffect, useState } from 'react';
import { PaySplitLogo } from '../components/DesignSystem';
import { SessionExpiredBanner } from '../components/States';
import { useAuth } from '../context/AuthContext';
import { dashboardService } from '../services/dashboardService';

const CUSTOMER_TABS = [
  { path: '/dashboard', matchPrefixes: ['/dashboard', '/onboarding'], label: 'Dashboard', mobileLabel: 'Home' },
  { path: '/transactions', matchPrefixes: ['/transactions'], label: 'Transactions', mobileLabel: 'History' },
  { path: '/wallets', matchPrefixes: ['/wallets', '/beneficiaries'], label: 'Destination', mobileLabel: 'Destination' },
  { path: '/split-rules', matchPrefixes: ['/split-rules'], label: 'Split Rules', mobileLabel: 'Split Rules' },
];

const ADMIN_TABS = [
  { path: '/admin/overview', matchPrefixes: ['/admin/overview'], exact: true, altExact: '/admin', label: 'Overview', mobileLabel: 'Overview' },
  { path: '/admin/users', matchPrefixes: ['/admin/users'], label: 'Manage Users', mobileLabel: 'Users' },
  { path: '/admin/operations', matchPrefixes: ['/admin/operations', '/admin/reconciliation', '/admin/audit'], label: 'Operations', mobileLabel: 'Ops' },
  { path: '/admin/settings', matchPrefixes: ['/admin/settings'], label: 'Settings', mobileLabel: 'Settings' },
];

function isTabActive(currentPath, tab) {
  if (tab.altExact && currentPath === tab.altExact) return true;
  if (tab.exact) return currentPath === tab.path;
  return tab.matchPrefixes.some((p) => currentPath === p || currentPath.startsWith(`${p}/`));
}

function TabIcon({ id }) {
  if (id === '/dashboard') {
    return (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3 9.5 10 3l7 6.5V17a1 1 0 0 1-1 1h-4v-5H8v5H4a1 1 0 0 1-1-1V9.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    );
  }
  if (id === '/transactions') {
    return (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M4 6h12M4 10h8M4 14h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (id === '/wallets') {
    return (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="2.5" y="4.5" width="15" height="11" rx="2" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="13.5" cy="10" r="1.4" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M4 5h12M4 10h12M4 15h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="7" cy="5" r="1.5" fill="currentColor" />
      <circle cx="13" cy="10" r="1.5" fill="currentColor" />
      <circle cx="9" cy="15" r="1.5" fill="currentColor" />
    </svg>
  );
}

export function AppLayout({ currentPath, navigate, children, portal = 'web' }) {
  const { user, adminSession, logoutCustomer, logoutAdmin, sessionExpiredReason, clearExpiredBanner } = useAuth();
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [virtualAccount, setVirtualAccount] = useState(null);
  const [copiedAcct, setCopiedAcct] = useState(false);

  useEffect(() => {
    setProfileMenuOpen(false);
    setLogoutConfirmOpen(false);
  }, [currentPath]);

  useEffect(() => {
    if (!profileMenuOpen || portal !== 'web' || !user?.id) return;
    let cancelled = false;
    dashboardService
      .getVirtualAccount()
      .then((res) => {
        if (!cancelled) setVirtualAccount(res?.virtual_account || res || null);
      })
      .catch(() => {
        if (!cancelled) setVirtualAccount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [profileMenuOpen, portal, user?.id]);

  const handleLogout = async () => {
    setProfileMenuOpen(false);
    setLogoutConfirmOpen(false);
    if (portal === 'admin') {
      await logoutAdmin();
      navigate('/admin/login');
    } else {
      await logoutCustomer();
      navigate('/');
    }
  };

  const handleCopyAccount = async (acctNum) => {
    if (!acctNum || acctNum === 'Not provisioned') return;
    try {
      await navigator.clipboard.writeText(String(acctNum));
      setCopiedAcct(true);
      setTimeout(() => setCopiedAcct(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  if (portal === 'admin') {
    const adminName = adminSession?.firstName || 'Admin';
    const adminInitial = adminName.charAt(0).toUpperCase();

    return (
      <div className="app-shell">
        <header className="top-navbar">
          <div className="top-navbar-left">
            <button
              type="button"
              onClick={() => navigate('/admin/overview')}
              style={{ border: 0, background: 'transparent', padding: 0 }}
              aria-label="PaySplit Admin Overview"
            >
              <PaySplitLogo />
            </button>
            <span className="badge badge-neutral">Admin</span>
          </div>

          <nav className="top-nav-tabs" aria-label="Admin navigation">
            {ADMIN_TABS.map((tab) => (
              <button
                key={tab.path}
                type="button"
                className={`top-nav-tab${isTabActive(currentPath, tab) ? ' active' : ''}`}
                onClick={() => navigate(tab.path)}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          <div className="top-navbar-right">
            <button
              type="button"
              className="icon-circle-btn"
              aria-label="Search users"
              title="Search users"
              onClick={() => navigate('/admin/users')}
            >
              <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </svg>
            </button>

            <button
              type="button"
              className="icon-circle-btn"
              aria-label="Reconciliation and operations alerts"
              title="Operations"
              onClick={() => navigate('/admin/operations')}
            >
              <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M5 14h10l-1.2-2.2V8.8a3.8 3.8 0 1 0-7.6 0v3L5 14Zm3.2 2.2a2 2 0 0 0 3.6 0" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            <button
              type="button"
              className="profile-pill"
              onClick={() => navigate('/admin/settings')}
              aria-label="Admin profile and settings"
            >
              <span className="profile-avatar" aria-hidden="true">{adminInitial}</span>
              <span>{adminName}</span>
            </button>
          </div>
        </header>

        <main className="app-main">
          <div className="app-content fade-in">
            <SessionExpiredBanner message={sessionExpiredReason} onDismiss={clearExpiredBanner} />
            {children}
          </div>
        </main>

        <nav className="mobile-bottom-bar" aria-label="Admin mobile navigation">
          {ADMIN_TABS.map((tab) => {
            const active = isTabActive(currentPath, tab);
            return (
              <button
                key={tab.path}
                type="button"
                className={`mobile-tab-btn${active ? ' active' : ''}`}
                onClick={() => navigate(tab.path)}
              >
                <TabIcon id={tab.path === '/admin/users' ? '/wallets' : tab.path === '/admin/operations' ? '/transactions' : '/dashboard'} />
                <span>{tab.mobileLabel}</span>
              </button>
            );
          })}
        </nav>
      </div>
    );
  }

  const firstName = user?.first_name || 'Account';
  const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || firstName;
  const initial = firstName.charAt(0).toUpperCase();
  const avatarUrl = user?.id ? localStorage.getItem(`paysplit_avatar_${user.id}`) : null;
  const tierLabel = user?.kyc_status === 'APPROVED' ? 'Tier 1' : 'Unverified';
  const accountNumber = virtualAccount?.account_number || 'Not provisioned';
  const accountName = virtualAccount?.account_name || fullName;
  const bankLabel = virtualAccount?.bank_name
    ? `${virtualAccount.bank_name} / PaySplit`
    : 'Providus Bank / PaySplit';
  const isWalletSection = currentPath.startsWith('/wallets') || currentPath.startsWith('/beneficiaries');

  return (
    <div className="app-shell">
      <header className="top-navbar">
        <div className="top-navbar-left">
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            style={{ border: 0, background: 'transparent', padding: 0 }}
            aria-label="PaySplit Dashboard"
          >
            <PaySplitLogo />
          </button>
        </div>

        <nav className="top-nav-tabs" aria-label="Primary navigation">
          {CUSTOMER_TABS.map((tab) => (
            <button
              key={tab.path}
              type="button"
              className={`top-nav-tab${isTabActive(currentPath, tab) ? ' active' : ''}`}
              onClick={() => navigate(tab.path)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div className="top-navbar-right">
          <button
            type="button"
            className="icon-circle-btn"
            aria-label="Search transactions"
            title="Search transactions"
            onClick={() => navigate('/transactions')}
          >
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
              <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>

          <button
            type="button"
            className="icon-circle-btn"
            aria-label="Notifications and alerts"
            title="Notifications"
            onClick={() => navigate('/settings')}
          >
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M5 14h10l-1.2-2.2V8.8a3.8 3.8 0 1 0-7.6 0v3L5 14Zm3.2 2.2a2 2 0 0 0 3.6 0" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="notif-dot" aria-hidden="true" />
          </button>

          <button
            type="button"
            className="profile-pill"
            onClick={() => setProfileMenuOpen((prev) => !prev)}
            aria-expanded={profileMenuOpen}
            aria-haspopup="dialog"
            aria-label={`Account menu for ${fullName}`}
          >
            {avatarUrl ? (
              <img
                src={avatarUrl}
                alt={firstName}
                className="profile-avatar"
                style={{ objectFit: 'cover' }}
              />
            ) : (
              <span className="profile-avatar" aria-hidden="true">{initial}</span>
            )}
            <span>{firstName}</span>
          </button>
        </div>
      </header>

      {profileMenuOpen && (
        <div
          className="profile-popover-backdrop"
          role="presentation"
          onClick={() => setProfileMenuOpen(false)}
        >
          <div
            className="profile-popover-card"
            role="dialog"
            aria-modal="true"
            aria-label="Account summary"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="profile-popover-header">
              <div className="profile-popover-user">
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt={fullName}
                    className="profile-popover-avatar"
                  />
                ) : (
                  <span className="profile-popover-avatar" aria-hidden="true">{initial}</span>
                )}
                <div>
                  <div className="profile-popover-name">{fullName}</div>
                  <div className="profile-popover-tier">{tierLabel}</div>
                </div>
              </div>
              <button
                type="button"
                className="profile-popover-close"
                onClick={() => setProfileMenuOpen(false)}
                aria-label="Close account summary"
              >
                ×
              </button>
            </div>

            <div className="profile-popover-divider" />

            <div className="profile-popover-details">
              <div className="profile-popover-acct-row">
                <div>
                  <div className="profile-popover-label">Account Number</div>
                  <div className="profile-popover-acct-num">{accountNumber}</div>
                </div>
                {virtualAccount?.account_number && (
                  <button
                    type="button"
                    className="profile-popover-copy"
                    onClick={() => handleCopyAccount(virtualAccount.account_number)}
                    title={copiedAcct ? 'Copied!' : 'Copy account number'}
                    aria-label="Copy account number"
                  >
                    {copiedAcct ? (
                      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                        <path d="m4.5 10.5 3.5 3.5 7.5-8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                        <rect x="7" y="7" width="9" height="10" rx="1.8" stroke="currentColor" strokeWidth="1.6" />
                        <path d="M4.5 13H4a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 3h7a1.5 1.5 0 0 1 1.5 1.5V5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                      </svg>
                    )}
                  </button>
                )}
              </div>

              <div>
                <div className="profile-popover-label">Account Name</div>
                <div className="profile-popover-value">{accountName}</div>
              </div>

              <div>
                <div className="profile-popover-label">Bank Name</div>
                <div className="profile-popover-value">{bankLabel}</div>
              </div>
            </div>

            <div className="profile-popover-actions">
              <button
                type="button"
                className="profile-popover-btn-logout"
                onClick={() => {
                  setProfileMenuOpen(false);
                  setLogoutConfirmOpen(true);
                }}
              >
                Log Out
              </button>
              <button
                type="button"
                className="profile-popover-btn-view"
                onClick={() => {
                  setProfileMenuOpen(false);
                  navigate('/settings');
                }}
              >
                View Profile
              </button>
            </div>
          </div>
        </div>
      )}

      {logoutConfirmOpen && (
        <div
          className="profile-popover-backdrop"
          role="presentation"
          onClick={() => setLogoutConfirmOpen(false)}
        >
          <div
            className="signout-confirm-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="signout-confirm-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="signout-confirm-title" className="signout-confirm-title">
              Sign out of Paysplit?
            </h2>
            <p className="signout-confirm-desc">
              If you sign out You&apos;ll need to sign in again to access your account.
            </p>
            <div className="profile-popover-actions">
              <button
                type="button"
                className="profile-popover-btn-logout"
                onClick={() => setLogoutConfirmOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="profile-popover-btn-view"
                onClick={handleLogout}
              >
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}

      {isWalletSection && (
        <div style={{ background: 'var(--surface-white)', borderBottom: '1px solid var(--gray-150)', padding: '0.5rem var(--ps-space-6)' }}>
          <div style={{ maxWidth: 1320, margin: '0 auto' }} className="row-gap">
            <button
              type="button"
              className={`btn btn-sm ${currentPath.startsWith('/wallets') ? 'btn-primary' : 'btn-inactive'}`}
              onClick={() => navigate('/wallets')}
            >
              Savings Wallets
            </button>
            <button
              type="button"
              className={`btn btn-sm ${currentPath.startsWith('/beneficiaries') ? 'btn-primary' : 'btn-inactive'}`}
              onClick={() => navigate('/beneficiaries')}
            >
              External Recipients (Beneficiaries)
            </button>
          </div>
        </div>
      )}

      <main className="app-main">
        <div className="app-content fade-in">
          <SessionExpiredBanner message={sessionExpiredReason} onDismiss={clearExpiredBanner} />
          {children}
        </div>
      </main>

      <nav className="mobile-bottom-bar" aria-label="Mobile navigation">
        {CUSTOMER_TABS.map((tab) => {
          const active = isTabActive(currentPath, tab);
          return (
            <button
              key={tab.path}
              type="button"
              className={`mobile-tab-btn${active ? ' active' : ''}`}
              onClick={() => navigate(tab.path)}
            >
              <TabIcon id={tab.path} />
              <span>{tab.mobileLabel}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
