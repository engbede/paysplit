import { apiRequest } from './apiClient';

export const rulesService = {
  list(status = 'ALL') {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    return apiRequest(`/rules${qs}`, { portal: 'web' });
  },
  create(payload) {
    return apiRequest('/rules', { method: 'POST', body: payload, portal: 'web' });
  },
  get(id) {
    return apiRequest(`/rules/${id}`, { portal: 'web' });
  },
  confirm(id) {
    return apiRequest(`/rules/${id}/confirm`, { method: 'POST', portal: 'web' });
  },
  update(id, payload) {
    return apiRequest(`/rules/${id}`, { method: 'PATCH', body: payload, portal: 'web' });
  },
  pause(id) {
    return apiRequest(`/rules/${id}/pause`, { method: 'POST', portal: 'web' });
  },
  resume(id) {
    return apiRequest(`/rules/${id}/resume`, { method: 'POST', portal: 'web' });
  },
  archive(id) {
    return apiRequest(`/rules/${id}`, { method: 'DELETE', portal: 'web' });
  },
};
