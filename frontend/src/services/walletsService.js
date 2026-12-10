import { apiRequest, newIdempotencyKey } from './apiClient';

export const walletsService = {
  list() {
    return apiRequest('/wallets', { portal: 'web' });
  },
  create(payload) {
    return apiRequest('/wallets', { method: 'POST', body: payload, portal: 'web' });
  },
  get(id) {
    return apiRequest(`/wallets/${id}`, { portal: 'web' });
  },
  update(id, payload) {
    return apiRequest(`/wallets/${id}`, { method: 'PATCH', body: payload, portal: 'web' });
  },
  archive(id) {
    return apiRequest(`/wallets/${id}`, { method: 'DELETE', portal: 'web' });
  },
  getActivity(id, page = 1, pageSize = 20) {
    return apiRequest(`/wallets/${id}/activity?page=${page}&page_size=${pageSize}`, { portal: 'web' });
  },
  moveToSalary(id, amount_kobo, idempotencyKey = newIdempotencyKey()) {
    return apiRequest(`/wallets/${id}/move-to-salary`, {
      method: 'POST',
      body: { amount_kobo },
      idempotencyKey,
      portal: 'web',
    });
  },
};
