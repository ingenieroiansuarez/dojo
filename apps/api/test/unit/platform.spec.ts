import { fingerprint } from '../../src/platform/idempotency.service';
import { backoffMs } from '../../src/outbox/outbox-relay';
import { OutboxService } from '../../src/platform/outbox.service';

describe('idempotency fingerprint', () => {
  it('is stable under key order and sensitive to values', () => {
    expect(fingerprint({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(
      fingerprint({ b: { d: [1, 2], c: 2 }, a: 1 }),
    );
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
    expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]));
  });
});

describe('outbox backoff', () => {
  it('grows exponentially and is capped', () => {
    const o = { baseDelayMs: 1000, maxDelayMs: 60_000 };
    expect([1, 2, 3, 4].map((n) => backoffMs(n, o))).toEqual([1000, 2000, 4000, 8000]);
    expect(backoffMs(20, o)).toBe(60_000);
  });
});

describe('OutboxService catalog validation', () => {
  const client = { query: jest.fn().mockResolvedValue({ rows: [{ id: 'x' }] }) };
  const outbox = new OutboxService();

  it('rejects uncatalogued types and missing required payload fields before touching the DB', async () => {
    await expect(
      outbox.enqueue(client as never, {
        tenantId: 't',
        type: 'affiliation.deleted' as never,
        payload: {},
      }),
    ).rejects.toThrow(/Unknown event type/);
    await expect(
      outbox.enqueue(client as never, {
        tenantId: 't',
        type: 'payment.succeeded',
        payload: { payment_id: 'p' },
      }),
    ).rejects.toThrow(/requires amount_minor/);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('writes the catalogued version', async () => {
    const id = await outbox.enqueue(client as never, {
      tenantId: 't',
      type: 'affiliation.approved',
      payload: { affiliation_id: 'a' },
    });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(client.query.mock.calls[0][1]).toEqual([
      id,
      't',
      'affiliation.approved',
      1,
      { affiliation_id: 'a' },
    ]);
  });
});
