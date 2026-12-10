import { apiRequest, newIdempotencyKey } from './apiClient';

export const allocationsService = {
  previewRunNow(payload = {}) {
    return apiRequest('/allocations/run-now/preview', { method: 'POST', body: payload, portal: 'web' });
  },
  confirmRunNow(payload = {}, idempotencyKey = newIdempotencyKey()) {
    return apiRequest('/allocations/run-now', {
      method: 'POST',
      body: payload,
      idempotencyKey,
      portal: 'web',
    });
  },
  listExecutions(page = 1, pageSize = 20) {
    return apiRequest(`/allocations/executions?page=${page}&page_size=${pageSize}`, { portal: 'web' });
  },
  getExecution(id) {
    return apiRequest(`/allocations/executions/${id}`, { portal: 'web' });
  },
};
