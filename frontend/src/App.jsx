import { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary, LoadingBlock } from './components/States';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppLayout } from './layouts/AppLayout';
import {
  AdminOperationsPage,
  AdminOverviewPage,
  AdminSettingsPage,
  AdminUserDetailPage,
  AdminUsersPage,
} from './pages/admin/AdminPages';
import {
  AdminForgotPasswordPage,
  AdminLoginPage,
  ForgotPasswordPage,
  LoginPage,
  RegisterPage,
  VerifyEmailPage,
} from './pages/auth/AuthPages';
import { BeneficiariesPage } from './pages/beneficiaries/BeneficiariesPage';
import { DashboardPage } from './pages/dashboard/DashboardPage';
import { LandingPage } from './pages/landing/LandingPage';
import { KycOnboardingPage } from './pages/onboarding/KycOnboardingPage';
import { SettingsPage } from './pages/settings/SettingsPage';
import { SplitRulesPage } from './pages/split-rules/SplitRulesPage';
import { TransactionsPage } from './pages/transactions/TransactionsPage';
import { WalletsPage } from './pages/wallets/WalletsPage';

function RouterShell() {
  const { user, adminSession, initializing } = useAuth();
  const [path, setPath] = useState(() =>
    typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/'
  );
  const pathname = path.split('?')[0];

  const navigate = useCallback((nextPath) => {
    const cleanNext = nextPath || '/';
    if (typeof window !== 'undefined' && `${window.location.pathname}${window.location.search}` !== cleanNext) {
      window.history.pushState({}, '', cleanNext);
    }
    setPath(cleanNext);
  }, []);

  useEffect(() => {
    const onPop = () => setPath(`${window.location.pathname}${window.location.search}`);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  if (initializing) {
    return (
      <div className="auth-page">
        <LoadingBlock label="Restoring PaySplit session..." />
      </div>
    );
  }

  // Public auth routes
  if (pathname === '/register') return <RegisterPage navigate={navigate} />;
  if (pathname === '/verify-email') return <VerifyEmailPage navigate={navigate} />;
  if (pathname === '/forgot-password') return <ForgotPasswordPage navigate={navigate} />;
  if (pathname === '/admin/login') return <AdminLoginPage navigate={navigate} />;
  if (pathname === '/admin/forgot-password') return <AdminForgotPasswordPage navigate={navigate} />;
  if (pathname === '/login') return <LoginPage navigate={navigate} />;

  // Admin portal routes
  if (pathname.startsWith('/admin')) {
    if (!adminSession?.authenticated) {
      return <AdminLoginPage navigate={navigate} />;
    }

    let page = <AdminOverviewPage navigate={navigate} />;
    let title = 'Admin Overview';

    const userMatch = pathname.match(/^\/admin\/users\/([^/]+)$/);
    if (userMatch) {
      page = <AdminUserDetailPage userId={userMatch[1]} navigate={navigate} />;
      title = 'User Detail';
    } else if (pathname === '/admin/users' || pathname.startsWith('/admin/users')) {
      page = <AdminUsersPage navigate={navigate} />;
      title = 'Manage Users';
    } else if (pathname.startsWith('/admin/settings')) {
      page = <AdminSettingsPage navigate={navigate} />;
      title = 'Admin Settings';
    } else if (
      pathname.startsWith('/admin/operations') ||
      pathname.startsWith('/admin/reconciliation') ||
      pathname.startsWith('/admin/audit')
    ) {
      page = <AdminOperationsPage navigate={navigate} initialSection={pathname.includes('audit') ? 'audit' : 'reconciliation'} />;
      title = 'Admin Operations';
    }

    return (
      <AppLayout currentPath={pathname} navigate={navigate} portal="admin" pageTitle={title}>
        {page}
      </AppLayout>
    );
  }

  // Unauthenticated Landing Page on root '/'
  if (!user) {
    return <LandingPage navigate={navigate} />;
  }

  let page = <DashboardPage navigate={navigate} />;
  let pageTitle = 'Dashboard';
  if (pathname.startsWith('/onboarding/kyc')) {
    page = <KycOnboardingPage navigate={navigate} />;
    pageTitle = 'Dashboard / Onboarding';
  } else if (pathname.startsWith('/wallets')) {
    page = <WalletsPage navigate={navigate} />;
    pageTitle = 'Savings Wallets';
  } else if (pathname.startsWith('/beneficiaries')) {
    page = <BeneficiariesPage navigate={navigate} />;
    pageTitle = 'Beneficiaries';
  } else if (pathname.startsWith('/split-rules')) {
    page = <SplitRulesPage navigate={navigate} />;
    pageTitle = 'Split Rules';
  } else if (pathname.startsWith('/transactions')) {
    page = <TransactionsPage navigate={navigate} />;
    pageTitle = 'Transactions';
  } else if (pathname.startsWith('/settings')) {
    page = <SettingsPage navigate={navigate} />;
    pageTitle = 'Settings';
  }

  return (
    <AppLayout currentPath={pathname} navigate={navigate} portal="web" pageTitle={pageTitle}>
      {page}
    </AppLayout>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <RouterShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
