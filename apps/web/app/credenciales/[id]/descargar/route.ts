import { apiUrl } from '../../../../lib/config';
import { sessionToken } from '../../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * D02-14 export of a credential (E01-03). The browser never holds the API token (ADR-015): this
 * route asks the API with the session cookie and passes the bundle through as a download.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const token = await sessionToken();
  if (!token || !UUID.test(id)) return new Response(null, { status: 404 });
  const res = await fetch(`${apiUrl()}/v1/me/credentials/${id}/export`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok)
    return new Response(null, {
      status: res.status === 401 ? 401 : res.status === 403 ? 403 : 404,
    });
  return new Response(await res.text(), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="credencial-${id}.json"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
