import axios from 'axios';

export const TOKEN_KEY = 'sc_token';

const api = axios.create({
  baseURL: `${import.meta.env.VITE_API_URL || ''}/api`,
  timeout: 60_000,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (error) => {
    if (error.response?.status === 401 && localStorage.getItem(TOKEN_KEY)) {
      localStorage.removeItem(TOKEN_KEY);
      if (!window.location.pathname.startsWith('/login')) window.location.assign('/login');
    }
    return Promise.reject(error);
  },
);

/**
 * POSTs and reads a server-sent event stream (Learning Assistant). Calls
 * onEvent(name, data) for each event. Returns when the stream ends; throws on
 * HTTP errors with the API's message.
 */
export async function postStream(path, body, onEvent, { signal } = {}) {
  const res = await fetch(`${api.defaults.baseURL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem(TOKEN_KEY) || ''}` },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.message || 'Something went wrong. Please try again.');
    err.response = { status: res.status, data };
    throw err;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const event = block.match(/^event: (.*)$/m)?.[1];
      const data = block.match(/^data: (.*)$/m)?.[1];
      if (event && data) onEvent(event, JSON.parse(data));
    }
  }
}

/** Message from the API's { success:false, message } shape, or a generic fallback. */
export function errorMessage(error) {
  return (
    error?.response?.data?.message ||
    (!error?.isAxiosError && error?.name !== 'TypeError' && error?.message) ||
    'Something went wrong. Please try again.'
  );
}

export default api;
