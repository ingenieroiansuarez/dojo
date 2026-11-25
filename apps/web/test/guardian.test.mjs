import assert from 'node:assert/strict';
import { test } from 'node:test';
import { consentAction } from '../lib/guardian.ts';

const academy = (status, consent) => ({
  affiliation_id: 'a',
  academy_name: 'A',
  status,
  is_primary: false,
  consent: { consent_id: null, expires_at: null, effective: false, status: 'none', ...consent },
});

test('guardian consent: withdraw a live one anywhere, give one for a pending or approved link', () => {
  for (const status of ['requested', 'approved', 'rejected', 'inactive', 'alumni'])
    assert.equal(
      consentAction(academy(status, { consent_id: 'c', status: 'granted', effective: true })),
      'revoke',
    );
  for (const af of ['requested', 'approved'])
    for (const status of ['none', 'revoked', 'expired'])
      assert.equal(consentAction(academy(af, { status })), 'grant');
  for (const status of ['rejected', 'inactive', 'alumni'])
    assert.equal(consentAction(academy(status, { status: 'none' })), null);
});
