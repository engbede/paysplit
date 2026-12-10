import { apiRequest } from './apiClient';

function toQuery(params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  });
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export const dashboardService = {
  getSummary(params = {}) {
    return apiRequest(`/dashboard/summary${toQuery(params)}`, { portal: 'web' });
  },
  provisionVirtualAccount() {
    return apiRequest('/collections/virtual-account', { method: 'POST', portal: 'web' });
  },
  getVirtualAccount() {
    return apiRequest('/collections/virtual-account', { portal: 'web' });
  },
  getSalarySettings() {
    return apiRequest('/collections/salary-settings', { portal: 'web' });
  },
  updateSalarySettings(expected_salary_day) {
    return apiRequest('/collections/salary-settings', {
      method: 'PATCH',
      body: { expected_salary_day },
      portal: 'web',
    });
  },
  listSalaryPayments(params = {}) {
    return apiRequest(`/collections/salary-payments${toQuery(params)}`, { portal: 'web' });
  },
  getSalaryPayment(id) {
    return apiRequest(`/collections/salary-payments/${id}`, { portal: 'web' });
  },
  classifySalaryPayment(id, payload) {
    return apiRequest(`/collections/salary-payments/${id}/classify`, {
      method: 'POST',
      body: payload,
      portal: 'web',
    });
  },
};
