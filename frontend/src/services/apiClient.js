/**
 * Centralized HTTP client for PaySplit OpenAPI backend.
 * Security invariants:
 * - Access tokens and CSRF tokens are kept strictly in module memory (never localStorage or sessionStorage).
 * - Refresh tokens rely on HttpOnly cookies sent automatically with credentials: 'include'.
 * - Mutating calls include X-CSRF-Token when authenticated.
 */

const BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '');

const portalTokens = {
  web: { accessToken: null, csrfToken: null },
  admin: { accessToken: null, csrfToken: null },
};

const refreshPromises = {
  web: null,
  admin: null,
};

let authFailureHandlers = {
  web: null,
  admin: null,
};

export class ApiClientError extends Error {
  constructor({ status, code, message, requestId = null, details = null, isNetworkError = false }) {
    super(message || 'Request failed');
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code || 'REQUEST_FAILED';
    this.requestId = requestId;
    this.details = details;
    this.isNetworkError = isNetworkError;
  }
}

export function setPortalSession(portal, accessToken, csrfToken) {
  portalTokens[portal] = {
    accessToken: accessToken || null,
    csrfToken: csrfToken || null,
  };
}

export function clearPortalSession(portal) {
  portalTokens[portal] = { accessToken: null, csrfToken: null };
}

export function getPortalToken(portal) {
  return portalTokens[portal]?.accessToken || null;
}

export function registerAuthFailureHandler(portal, handler) {
  authFailureHandlers[portal] = handler;
}

export function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function readCookie(name) {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function getCsrfToken(portal) {
  const mem = portalTokens[portal]?.csrfToken;
  if (mem) return mem;
  const cookieName = portal === 'admin' ? 'paysplit_admin_csrf_token' : 'paysplit_csrf_token';
  return readCookie(cookieName);
}

async function parseErrorResponse(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    return new ApiClientError({
      status: response.status,
      code: `HTTP_${response.status}`,
      message: response.statusText || `Request failed (${response.status})`,
    });
  }
  if (payload && payload.error) {
    return new ApiClientError({
      status: response.status,
      code: payload.error.code || `HTTP_${response.status}`,
      message: payload.error.message || 'Request failed',
      requestId: payload.error.request_id || null,
      details: payload.error.details || null,
    });
  }
  if (payload && payload.detail) {
    const msg = Array.isArray(payload.detail)
      ? payload.detail.map((item) => item.msg || JSON.stringify(item)).join('; ')
      : String(payload.detail);
    return new ApiClientError({
      status: response.status,
      code: 'VALIDATION_ERROR',
      message: msg,
      details: payload.detail,
    });
  }
  return new ApiClientError({
    status: response.status,
    code: `HTTP_${response.status}`,
    message: `Request failed (${response.status})`,
  });
}

export async function refreshPortalSession(portal = 'web') {
  if (refreshPromises[portal]) {
    return refreshPromises[portal];
  }
  const refreshPath = portal === 'admin' ? '/admin/auth/refresh' : '/auth/refresh';
  const csrf = getCsrfToken(portal);
  refreshPromises[portal] = (async () => {
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (csrf) {
        headers['X-CSRF-Token'] = csrf;
      }
      const response = await fetch(`${BASE_URL}${refreshPath}`, {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      if (!response.ok) {
        clearPortalSession(portal);
        return false;
      }
      const data = await response.json();
      setPortalSession(portal, data.access_token, data.csrf_token || csrf);
      return true;
    } catch {
      return false;
    } finally {
      refreshPromises[portal] = null;
    }
  })();
  return refreshPromises[portal];
}

export async function apiRequest(
  path,
  {
    method = 'GET',
    body = undefined,
    portal = 'web',
    headers = {},
    idempotencyKey = undefined,
    skipAuthRefresh = false,
    responseType = 'json',
  } = {}
) {
  const url = path.startsWith('/api/') ? path : `${BASE_URL}${path}`;
  const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());

  const buildHeaders = () => {
    const reqHeaders = { ...headers };
    if (body !== undefined && !(body instanceof FormData) && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    const token = portalTokens[portal]?.accessToken;
    if (token) {
      reqHeaders.Authorization = `Bearer ${token}`;
    }
    if (isMutating) {
      const csrf = getCsrfToken(portal);
      if (csrf) {
        reqHeaders['X-CSRF-Token'] = csrf;
      }
    }
    if (idempotencyKey) {
      reqHeaders['Idempotency-Key'] = idempotencyKey;
    }
    return reqHeaders;
  };

  let response;
  try {
    response = await fetch(url, {
      method,
      credentials: 'include',
      headers: buildHeaders(),
      body:
        body === undefined
          ? undefined
          : body instanceof FormData
            ? body
            : JSON.stringify(body),
    });
  } catch (networkErr) {
    throw new ApiClientError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Unable to reach PaySplit servers. Check your connection and retry.',
      details: { cause: networkErr?.message || 'offline' },
      isNetworkError: true,
    });
  }

  if (response.status === 401 && !skipAuthRefresh) {
    const refreshed = await refreshPortalSession(portal);
    if (refreshed) {
      try {
        response = await fetch(url, {
          method,
          credentials: 'include',
          headers: buildHeaders(),
          body:
            body === undefined
              ? undefined
              : body instanceof FormData
                ? body
                : JSON.stringify(body),
        });
      } catch (retryErr) {
        throw new ApiClientError({
          status: 0,
          code: 'NETWORK_ERROR',
          message: 'Unable to reach PaySplit servers. Check your connection and retry.',
          isNetworkError: true,
        });
      }
    } else if (authFailureHandlers[portal]) {
      authFailureHandlers[portal]();
    }
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  if (response.status === 204) {
    return null;
  }

  if (responseType === 'blob') {
    const blob = await response.blob();
    const disposition = response.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="?([^";]+)"?/i);
    return { blob, filename: match ? match[1] : 'paysplit-statement' };
  }

  return response.json();
}
