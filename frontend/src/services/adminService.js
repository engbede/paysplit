import {
  apiRequest,
  clearPortalSession,
  newIdempotencyKey,
  refreshPortalSession,
  setPortalSession,
} from './apiClient';

function toQuery(params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  });
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export const adminService = {
  async login(payload) {
    const res = await apiRequest('/admin/auth/login', {
      method: 'POST',
      body: payload,
      portal: 'admin',
      skipAuthRefresh: true,
    });
    setPortalSession('admin', res.access_token, res.csrf_token);
    return res;
  },
  refresh() {
    return refreshPortalSession('admin');
  },
  async logout() {
    try {
      await apiRequest('/admin/auth/logout', { method: 'POST', portal: 'admin', skipAuthRefresh: true });
    } finally {
      clearPortalSession('admin');
    }
  },
  forgotPassword(email) {
    return apiRequest('/admin/auth/forgot-password', { method: 'POST', body: { email }, skipAuthRefresh: true });
  },
  resetPassword(payload) {
    return apiRequest('/admin/auth/reset-password', { method: 'POST', body: payload, skipAuthRefresh: true });
  },
  updateProfile(payload) {
    return apiRequest('/admin/settings/profile', { method: 'PATCH', body: payload, portal: 'admin' });
  },
  changePassword(payload) {
    return apiRequest('/admin/settings/change-password', { method: 'POST', body: payload, portal: 'admin' });
  },
  getOverview() {
    return apiRequest('/admin/overview', { portal: 'admin' });
  },
  listUsers(params = {}) {
    return apiRequest(`/admin/users${toQuery(params)}`, { portal: 'admin' });
  },
  getUser(id) {
    return apiRequest(`/admin/users/${id}`, { portal: 'admin' });
  },
  getUserDestinations(id) {
    return apiRequest(`/admin/users/${id}/destinations`, { portal: 'admin' });
  },
  listSalaryPayments(params = {}) {
    return apiRequest(`/admin/salary-payments${toQuery(params)}`, { portal: 'admin' });
  },
  listSplitExecutions(params = {}) {
    return apiRequest(`/admin/split-executions${toQuery(params)}`, { portal: 'admin' });
  },
  previewTestPayin(userId) {
    return apiRequest(`/admin/test-payins/preview/${userId}`, { portal: 'admin' });
  },
  initiateTestPayin(payload, idempotencyKey = newIdempotencyKey()) {
    return apiRequest('/admin/test-payin', {
      method: 'POST',
      body: payload,
      idempotencyKey,
      portal: 'admin',
    });
  },
  listTestPayins(params = {}) {
    return apiRequest(`/admin/test-payins${toQuery(params)}`, { portal: 'admin' });
  },
  getTestPayin(id) {
    return apiRequest(`/admin/test-payins/${id}`, { portal: 'admin' });
  },
  runReconciliation() {
    return apiRequest('/reconciliation/run', { method: 'POST', portal: 'admin' });
  },
  listConflicts(params = {}) {
    return apiRequest(`/reconciliation/conflicts${toQuery(params)}`, { portal: 'admin' });
  },
  resolveConflict(id, payload) {
    return apiRequest(`/reconciliation/conflicts/${id}/resolve`, {
      method: 'POST',
      body: payload,
      portal: 'admin',
    });
  },
  listOutbox(params = {}) {
    return apiRequest(`/admin/outbox${toQuery(params)}`, { portal: 'admin' });
  },
  replayOutbox(id) {
    return apiRequest(`/admin/outbox/${id}/replay`, { method: 'POST', portal: 'admin' });
  },
  listAuditLogs(params = {}) {
    return apiRequest(`/admin/audit-logs${toQuery(params)}`, { portal: 'admin' });
  },
};
