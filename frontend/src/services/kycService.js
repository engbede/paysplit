import { apiRequest } from './apiClient';

export const kycService = {
  getStatus() {
    return apiRequest('/kyc/status', { portal: 'web' });
  },
  submit(payload) {
    return apiRequest('/kyc/submit', { method: 'POST', body: payload, portal: 'web' });
  },
  verifyCode(payload) {
    return apiRequest('/kyc/verify-code', { method: 'POST', body: payload, portal: 'web' });
  },
  submitLiveness(payload) {
    return apiRequest('/kyc/liveness', { method: 'POST', body: payload, portal: 'web' });
  },
  getHistory() {
    return apiRequest('/kyc/history', { portal: 'web' });
  },
};
