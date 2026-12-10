import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { adminService } from '../services/adminService';
import {
  clearPortalSession,
  getPortalToken,
  refreshPortalSession,
  registerAuthFailureHandler,
} from '../services/apiClient';
import { authService } from '../services/authService';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [adminSession, setAdminSession] = useState(null);
  const [initializing, setInitializing] = useState(true);
  const [sessionExpiredReason, setSessionExpiredReason] = useState(null);

  const loadUser = useCallback(async () => {
    const me = await authService.getMe();
    setUser(me);
    setSessionExpiredReason(null);
    return me;
  }, []);

  const bootstrapSession = useCallback(async () => {
    setInitializing(true);
    try {
      const isAdminPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');
      if (isAdminPath) {
        const ok = await refreshPortalSession('admin');
        if (ok) {
          const overview = await adminService.getOverview();
          setAdminSession({ authenticated: true, overview });
        } else {
          setAdminSession(null);
        }
      } else {
        const ok = await refreshPortalSession('web');
        if (ok) {
          await loadUser();
        } else {
          setUser(null);
        }
      }
    } catch {
      setUser(null);
    } finally {
      setInitializing(false);
    }
  }, [loadUser]);

  useEffect(() => {
    registerAuthFailureHandler('web', () => {
      setUser(null);
      setSessionExpiredReason('Your PaySplit session expired. Please sign in again.');
    });
    registerAuthFailureHandler('admin', () => {
      setAdminSession(null);
      setSessionExpiredReason('Your admin session expired. Please sign in again.');
    });
    bootstrapSession();
  }, [bootstrapSession]);

  const loginCustomer = async (credentials) => {
    await authService.login(credentials);
    return loadUser();
  };

  const logoutCustomer = async () => {
    await authService.logout();
    setUser(null);
  };

  const loginAdmin = async (credentials) => {
    const res = await adminService.login(credentials);
    setAdminSession({
      authenticated: true,
      adminTier: res.admin_tier,
      email: credentials.email,
      firstName: 'Admin',
      lastName: '',
      phone: '',
    });
    setSessionExpiredReason(null);
    return res;
  };

  const logoutAdmin = async () => {
    await adminService.logout();
    clearPortalSession('admin');
    setAdminSession(null);
  };

  const refreshAdminCheck = async () => {
    if (getPortalToken('admin')) return true;
    const ok = await refreshPortalSession('admin');
    if (ok) {
      setAdminSession((prev) => prev || { authenticated: true });
    }
    return ok;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser,
        adminSession,
        setAdminSession,
        initializing,
        sessionExpiredReason,
        clearExpiredBanner: () => setSessionExpiredReason(null),
        loadUser,
        loginCustomer,
        logoutCustomer,
        loginAdmin,
        logoutAdmin,
        refreshAdminCheck,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
