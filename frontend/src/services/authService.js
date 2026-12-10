import { apiRequest, clearPortalSession, refreshPortalSession, setPortalSession } from './apiClient';

export const authService = {
  register(payload) {
    return apiRequest('/auth/register', { method: 'POST', body: payload, skipAuthRefresh: true });
  },
  verifyEmail({ email, otp }) {
    return apiRequest('/auth/verify-email', {
      method: 'POST',
      body: { email, otp },
      skipAuthRefresh: true,
    });
  },
  resendVerification(email) {
    return apiRequest('/auth/resend-verification', { method: 'POST', body: { email }, skipAuthRefresh: true });
  },
  async login(payload) {
    const res = await apiRequest('/auth/login', { method: 'POST', body: payload, portal: 'web', skipAuthRefresh: true });
    setPortalSession('web', res.access_token, res.csrf_token);
    return res;
  },
  refresh() {
    return refreshPortalSession('web');
  },
  async logout() {
    try {
      await apiRequest('/auth/logout', { method: 'POST', portal: 'web', skipAuthRefresh: true });
    } finally {
      clearPortalSession('web');
    }
  },
  forgotPassword(email) {
    return apiRequest('/auth/forgot-password', { method: 'POST', body: { email }, skipAuthRefresh: true });
  },
  resetPassword(payload) {
    return apiRequest('/auth/reset-password', { method: 'POST', body: payload, skipAuthRefresh: true });
  },
  getMe() {
    return apiRequest('/auth/me', { portal: 'web' });
  },
  updateProfile(payload) {
    return apiRequest('/auth/profile', { method: 'PATCH', body: payload, portal: 'web' });
  },
  changePassword(payload) {
    return apiRequest('/auth/change-password', { method: 'POST', body: payload, portal: 'web' });
  },
  async closeAccount(current_password) {
    await apiRequest('/auth/close-account', {
      method: 'POST',
      body: { current_password },
      portal: 'web',
    });
    clearPortalSession('web');
  },
};
