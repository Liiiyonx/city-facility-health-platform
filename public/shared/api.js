const CSRF_KEY = 'cityhealth_csrf';

export function currentCsrfToken() {
  try { return sessionStorage.getItem(CSRF_KEY) || ''; } catch { return ''; }
}

export function setCsrfToken(token) {
  try {
    if (token) sessionStorage.setItem(CSRF_KEY, token);
    else sessionStorage.removeItem(CSRF_KEY);
  } catch { /* storage may be unavailable */ }
}

export async function api(path, options = {}) {
  const { responseType = 'json', headers = {}, body, timeoutMs = 20000, signal, ...rest } = options;
  const requestHeaders = { Accept: responseType === 'blob' ? '*/*' : 'application/json', ...headers };
  let payload = body;
  if (body !== undefined && body !== null && !(body instanceof FormData) && typeof body !== 'string' && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) {
    payload = JSON.stringify(body);
    requestHeaders['Content-Type'] = 'application/json';
  }
  if (!['GET', 'HEAD'].includes((rest.method || 'GET').toUpperCase()) && currentCsrfToken()) {
    requestHeaders['X-CSRF-Token'] = currentCsrfToken();
  }
  if (options.demoUserId) requestHeaders['x-user-id'] = options.demoUserId;
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) controller.abort();
  let response;
  try {
    response = await fetch(path, { credentials: 'same-origin', ...rest, headers: requestHeaders, body: payload, signal: controller.signal });
  } catch {
    if (timedOut) throw new Error('请求超时，请检查网络后重试。');
    if (signal?.aborted) throw new Error('请求已取消。');
    throw new Error('无法连接服务，请检查网络或服务状态后重试。');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
  if (response.status === 401) {
    setCsrfToken('');
    const error = new Error('登录已过期，请重新登录。');
    error.code = 'UNAUTHORIZED';
    throw error;
  }
  if (responseType === 'blob') {
    if (!response.ok) {
      let message = `请求失败（${response.status}）`;
      try { const data = await response.json(); message = data?.error?.message || message; } catch { /* non-JSON error */ }
      throw new Error(message);
    }
    return response.blob();
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); }
    catch {
      if (!response.ok) throw new Error(`服务暂时不可用（${response.status}），请稍后重试。`);
      if (responseType === 'text') return text;
      throw new Error('服务返回了无法解析的数据。');
    }
  }
  if (!response.ok) throw new Error(data?.error?.message || `请求失败（${response.status}）`);
  if (responseType === 'text') return text;
  return data;
}
