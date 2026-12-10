import { apiRequest } from './apiClient';

export const beneficiariesService = {
  listBanks() {
    return apiRequest('/beneficiaries/banks', { portal: 'web' });
  },
  resolveAccount(payload) {
    return apiRequest('/beneficiaries/resolve', { method: 'POST', body: payload, portal: 'web' });
  },
  list() {
    return apiRequest('/beneficiaries', { portal: 'web' });
  },
  create(payload) {
    return apiRequest('/beneficiaries', { method: 'POST', body: payload, portal: 'web' });
  },
  get(id) {
    return apiRequest(`/beneficiaries/${id}`, { portal: 'web' });
  },
  getTransfers(id, page = 1, pageSize = 20) {
    return apiRequest(`/beneficiaries/${id}/transfers?page=${page}&page_size=${pageSize}`, { portal: 'web' });
  },
  update(id, payload) {
    return apiRequest(`/beneficiaries/${id}`, { method: 'PATCH', body: payload, portal: 'web' });
  },
  archive(id) {
    return apiRequest(`/beneficiaries/${id}`, { method: 'DELETE', portal: 'web' });
  },
};
