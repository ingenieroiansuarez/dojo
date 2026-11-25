import { apiUrl } from './config';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
  ) {
    super(`${status} ${title}`);
  }
}

/** Server-side call to the MAS API. The tenant header is only a selector: the API checks roles. */
export async function api<T>(
  path: string,
  opts: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    token?: string;
    tenantId?: string;
    idempotencyKey?: string;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.tenantId) headers['X-Tenant-Id'] = opts.tenantId;
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  const res = await fetch(apiUrl() + path, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    cache: 'no-store',
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const title =
      typeof data === 'object' &&
      data !== null &&
      typeof (data as { title?: unknown }).title === 'string'
        ? (data as { title: string }).title
        : res.statusText;
    throw new ApiError(res.status, title);
  }
  return data as T;
}

/** Server-side upload of raw bytes (diary media); answers like api(). */
export async function apiUpload<T>(
  path: string,
  opts: { token: string; contentType: string; bytes: ArrayBuffer },
): Promise<T> {
  const res = await fetch(apiUrl() + path, {
    method: 'PUT',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${opts.token}`,
      'Content-Type': opts.contentType,
    },
    body: opts.bytes,
    cache: 'no-store',
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const title =
      typeof data === 'object' &&
      data !== null &&
      typeof (data as { title?: unknown }).title === 'string'
        ? (data as { title: string }).title
        : res.statusText;
    throw new ApiError(res.status, title);
  }
  return data as T;
}
