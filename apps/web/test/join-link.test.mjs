import test from 'node:test';
import assert from 'node:assert/strict';
import { isInvitationToken, joinUrl, safeNext, tokenFromHash } from '../lib/join-link.ts';

const TOKEN = 'A'.repeat(20) + '-_' + 'z'.repeat(21); // 43 base64url chars, like the API secret

test('the secret goes in the fragment, never in the path or query', () => {
  const url = new URL(joinUrl('https://demo.example', TOKEN));
  assert.equal(url.pathname, '/unirse');
  assert.equal(url.search, '');
  assert.equal(url.hash, `#t=${TOKEN}`);
});

test('only well-formed tokens are accepted', () => {
  assert.equal(tokenFromHash(`#t=${TOKEN}`), TOKEN);
  assert.equal(tokenFromHash(`t=${TOKEN}`), TOKEN);
  for (const bad of ['', '#', '#t=', '#t=short', `#t=${TOKEN}&x=1`, `#t=${TOKEN}x`, '#t=<script>'])
    assert.equal(tokenFromHash(bad), null, bad);
  assert.equal(isInvitationToken(TOKEN + '='), false);
  assert.throws(() => joinUrl('https://demo.example', 'nope'));
});

test('post-login destinations stay on this site', () => {
  assert.equal(safeNext('/unirse', '/x'), '/unirse');
  assert.equal(safeNext('/academia/invitaciones', '/x'), '/academia/invitaciones');
  for (const bad of [
    '//evil.example',
    '/\\evil.example',
    'https://evil.example',
    '/a?b',
    '',
    5,
    null,
  ])
    assert.equal(safeNext(bad, '/x'), '/x', String(bad));
});
