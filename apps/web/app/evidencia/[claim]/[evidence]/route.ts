import { apiUrl } from '../../../../lib/config';
import { sessionToken } from '../../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PASS = [
  'content-type',
  'content-length',
  'content-disposition',
  'x-content-type-options',
  'content-security-policy',
  'cache-control',
];

/**
 * Prior-history documents (E01-02). The browser never holds the API token (ADR-015): this route
 * fetches the file with the session cookie and passes it through with the API's own safety
 * headers (PDFs download, images open sandboxed). With ?t=<tenant> it asks as teaching staff of
 * that academy, which the API allows only while the claim is shared with it.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ claim: string; evidence: string }> },
): Promise<Response> {
  const { claim, evidence } = await params;
  const tenant = new URL(req.url).searchParams.get('t');
  const token = await sessionToken();
  if (
    !token ||
    !UUID.test(claim) ||
    !UUID.test(evidence) ||
    (tenant !== null && !UUID.test(tenant))
  )
    return new Response(null, { status: 404 });
  const path = tenant
    ? `/v1/history-claims/${claim}/evidence/${evidence}`
    : `/v1/me/history-claims/${claim}/evidence/${evidence}`;
  const res = await fetch(apiUrl() + path, {
    headers: { Authorization: `Bearer ${token}`, ...(tenant ? { 'X-Tenant-Id': tenant } : {}) },
    cache: 'no-store',
  });
  if (!res.ok || !res.body) return new Response(null, { status: res.status === 401 ? 401 : 404 });
  const headers = new Headers();
  for (const h of PASS) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new Response(res.body, { status: 200, headers });
}
