import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRounds, parseTags } from '../lib/journal.ts';

const form = (entries) => {
  const fd = new FormData();
  for (const [k, v] of entries) fd.append(k, v);
  return fd;
};

test('round rows without minutes are skipped; unknown results and positions are dropped', () => {
  const rounds = parseRounds(
    form([
      ['minutes_1', '5'],
      ['partner_1', '  Ana  '],
      ['result_1', 'submitted_partner'],
      ['positions_1', 'pos-mount'],
      ['positions_1', 'pos-mount'],
      ['positions_1', 'mount'],
      ['minutes_2', ''],
      ['result_2', 'draw'],
      ['minutes_3', '6'],
      ['result_3', 'won'],
    ]),
  );
  assert.deepEqual(rounds, [
    {
      minutes: 5,
      partner_label: 'Ana',
      result: 'submitted_partner',
      positions: ['pos-mount'],
      notes: null,
    },
    { minutes: 6, partner_label: null, result: null, positions: [], notes: null },
  ]);
});

test('tags are trimmed, lower case, unique and at most ten', () => {
  assert.deepEqual(parseTags(' Guardia, guardia ,,Pases '), ['guardia', 'pases']);
  assert.equal(parseTags(Array.from({ length: 15 }, (_, i) => `t${i}`).join(',')).length, 10);
  assert.deepEqual(parseTags('x'.repeat(31)), []);
});

test('media: only listed types within the limit of their kind; m4a is sent as audio/mp4', async () => {
  const { mediaUpload } = await import('../lib/journal.ts');
  assert.deepEqual(mediaUpload({ type: 'image/jpeg', size: 1000 }), { contentType: 'image/jpeg' });
  assert.deepEqual(mediaUpload({ type: 'audio/x-m4a', size: 10 }), { contentType: 'audio/mp4' });
  assert.deepEqual(mediaUpload({ type: 'video/mp4', size: 25 * 1048576 }), {
    contentType: 'video/mp4',
  });
  assert.deepEqual(mediaUpload({ type: 'video/mp4', size: 25 * 1048576 + 1 }), { error: 'size' });
  assert.deepEqual(mediaUpload({ type: 'image/png', size: 5 * 1048576 + 1 }), { error: 'size' });
  assert.deepEqual(mediaUpload({ type: 'image/svg+xml', size: 10 }), { error: 'type' });
  assert.deepEqual(mediaUpload({ type: 'application/x-msdownload', size: 10 }), {
    error: 'type',
  });
  assert.deepEqual(mediaUpload({ type: 'image/jpeg', size: 0 }), { error: 'empty' });
});

test('media: inherited property names are not types', async () => {
  const { mediaUpload } = await import('../lib/journal.ts');
  for (const type of ['constructor', '__proto__', 'toString'])
    assert.deepEqual(mediaUpload({ type, size: 10 }), { error: 'type' });
});

test('competition form: empty optional fields become null or 0', async () => {
  const { parseCompetition } = await import('../lib/journal.ts');
  const form = (o) => ({ get: (k) => o[k] ?? null });
  assert.deepEqual(parseCompetition(form({ event_name: '  Copa demo ' })), {
    event_name: 'Copa demo',
    organizer: null,
    division: null,
    placement: null,
    matches_won: 0,
    matches_lost: 0,
    evidence_url: null,
  });
  assert.deepEqual(
    parseCompetition(
      form({
        event_name: 'Open',
        organizer: 'Liga',
        division: 'Adulto azul',
        placement: '2',
        matches_won: '3',
        matches_lost: '',
        evidence_url: ' https://example.org/r ',
      }),
    ),
    {
      event_name: 'Open',
      organizer: 'Liga',
      division: 'Adulto azul',
      placement: 2,
      matches_won: 3,
      matches_lost: 0,
      evidence_url: 'https://example.org/r',
    },
  );
});

test('competition evidence: only https links are shown', async () => {
  const { safeEvidenceUrl } = await import('../lib/journal.ts');
  assert.equal(safeEvidenceUrl('https://example.org/results'), 'https://example.org/results');
  for (const bad of ['http://example.org', 'javascript:alert(1)', 'https://', 'data:text/html,x'])
    assert.equal(safeEvidenceUrl(bad), null);
  assert.equal(safeEvidenceUrl(null), null);
});
