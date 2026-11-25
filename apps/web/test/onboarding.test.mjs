import test from 'node:test';
import assert from 'node:assert/strict';
import { nextSteps } from '../lib/onboarding.ts';

const ctx = (roles) => ({ tenant_id: 't', tenant_name: 'Org A', roles });
const aff = (o) => ({
  affiliation_id: 'a',
  academy_name: 'Academia A',
  identity_display_name: 'Yo',
  managed: false,
  status: 'approved',
  is_primary: false,
  ...o,
});
const kinds = (steps) => steps.map((s) => s.kind);

test('staff are sent to invite, not to join an academy', () => {
  assert.deepEqual(kinds(nextSteps([ctx(['owner'])], [])), ['invite']);
});

test('a newcomer is told to ask for an invitation and may enter a guardian code', () => {
  assert.deepEqual(kinds(nextSteps([], [])), ['join', 'claim']);
});

test('a student sees membership, primary academy and pending requests', () => {
  const steps = nextSteps(
    [ctx(['student'])],
    [aff({ is_primary: true }), aff({ academy_name: 'Academia B', status: 'requested' })],
  );
  assert.deepEqual(kinds(steps), ['member', 'pending', 'claim']);
  assert.deepEqual(steps[0], { kind: 'member', academies: ['Academia A'], primary: 'Academia A' });
});

test('a guardian sees the minors they support and is not told to join; rejected or alumni rows do not count as membership', () => {
  const steps = nextSteps(
    [ctx(['guardian'])],
    [
      aff({ managed: true, identity_display_name: 'Menor' }),
      aff({ managed: true, identity_display_name: 'Menor', affiliation_id: 'b' }),
      aff({ status: 'alumni' }),
    ],
  );
  assert.deepEqual(kinds(steps), ['guardian', 'claim']);
  assert.deepEqual(steps[0], { kind: 'guardian', minors: ['Menor'] });
});
