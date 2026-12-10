import { apiRequest } from './apiClient';

export const notificationsService = {
  list(page = 1, pageSize = 20) {
    return apiRequest(`/notifications?page=${page}&page_size=${pageSize}`, { portal: 'web' });
  },
  markRead(id) {
    return apiRequest(`/notifications/${id}/read`, { method: 'POST', portal: 'web' });
  },
  getSettings() {
    return apiRequest('/settings/notifications', { portal: 'web' });
  },
  updateSettings(payload) {
    return apiRequest('/settings/notifications', { method: 'PATCH', body: payload, portal: 'web' });
  },
};
