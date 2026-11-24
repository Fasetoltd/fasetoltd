const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

let memoryToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function buildApiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export class ApiHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
  }
}

export class OfflineNetworkError extends Error {
  constructor(message = 'Internet disconnected. Working in offline local storage mode.') {
    super(message);
    this.name = 'OfflineNetworkError';
  }
}

export function isNetworkOfflineError(err: unknown): boolean {
  if (err instanceof OfflineNetworkError) return true;
  if (err instanceof ApiHttpError) return false;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    return /failed to fetch|networkerror|load failed|network request failed|offline|internet disconnected/i.test(
      err.message
    );
  }
  return false;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
  } = {}
): Promise<T> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new OfflineNetworkError();
  }

  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(buildApiUrl(path), {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch (err) {
    if (isNetworkOfflineError(err)) {
      throw new OfflineNetworkError();
    }
    throw err;
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errData = (await res.json()) as { error?: string };
      if (errData?.error) message = errData.error;
    } catch {
      // ignore json parse error
    }
    if (
      res.status === 401 &&
      memoryToken &&
      !path.startsWith('/api/auth/login') &&
      !path.startsWith('/api/auth/setup') &&
      !path.startsWith('/api/auth/switch')
    ) {
      memoryToken = null;
      unauthorizedHandler?.();
      throw new ApiHttpError('Your session expired. Please sign in again.', 401);
    }
    throw new ApiHttpError(message, res.status);
  }

  return (await res.json()) as T;
}

export async function downloadBridgeScriptFile(): Promise<void> {
  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  const res = await fetch(buildApiUrl('/api/bridge-script'), { headers });
  if (!res.ok) {
    throw new Error('Unable to download print bridge script.');
  }
  const text = await res.text();
  const blob = new Blob([text], { type: 'application/javascript;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'velvora-print-bridge.mjs';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
