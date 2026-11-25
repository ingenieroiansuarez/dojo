const test = require('node:test');
const assert = require('node:assert/strict');
const { ROLES, isRole } = require('../dist/index.js');

test('roles are unique and include the spec roles', () => {
  assert.equal(new Set(ROLES).size, ROLES.length);
  for (const r of ['student', 'instructor', 'guardian', 'owner', 'platform_admin'])
    assert.ok(isRole(r));
});

test('isRole rejects unknown or non-string input', () => {
  assert.equal(isRole('superuser'), false);
  assert.equal(isRole(undefined), false);
  assert.equal(isRole({ role: 'owner' }), false);
});
