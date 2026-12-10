import { apiRequest } from './apiClient';

function toQuery(params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  });
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export const transactionsService = {
  list(params = {}) {
    return apiRequest(`/transactions${toQuery(params)}`, { portal: 'web' });
  },
  get(id) {
    return apiRequest(`/transactions/${id}`, { portal: 'web' });
  },
  getReceipt(id) {
    return apiRequest(`/transactions/${id}/receipt`, { portal: 'web' });
  },
  async exportStatement(params = {}) {
    const { blob, filename } = await apiRequest(`/transactions/statements/export${toQuery(params)}`, {
      portal: 'web',
      responseType: 'blob',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || `paysplit-statement.${params.format || 'csv'}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
  },
  getPayout(id) {
    return apiRequest(`/payouts/${id}`, { portal: 'web' });
  },
};
