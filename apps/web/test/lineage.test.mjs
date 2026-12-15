import test from 'node:test';
import assert from 'node:assert/strict';
import { actionsFor, lineageLevels, parseProposal, parseSource } from '../lib/lineage.ts';

const form = (entries) => {
  const fd = new FormData();
  for (const [k, v] of entries) fd.append(k, v);
  return fd;
};
const person = (id, name = id) => ({ identity_id: id, display_name: name });
const edge = (id, teacher, student, over = {}) => ({
  edge_id: id,
  discipline_code: 'bjj',
  relation: 'trained_under',
  teacher: person(teacher),
  student: person(student),
  started_on: null,
  ended_on: null,
  rank: null,
  promoted_on: null,
  status: 'confirmed',
  trust: 'confirmed',
  proposed_by_identity: student,
  teacher_confirmed: true,
  student_confirmed: true,
  my_side: null,
  sources: [],
  version: 2,
  created_at: '2026-12-15T00:00:00.000Z',
  closed_at: null,
  ...over,
});
const OTHER = '2a000000-0000-4000-8000-000000000002';

test('a training proposal carries its period only', () => {
  const body = parseProposal(
    form([
      ['counterpart_identity_id', OTHER],
      ['my_side', 'student'],
      ['relation', 'trained_under'],
      ['started_on', '2020-01-01'],
      ['ended_on', ''],
      ['rank', 'bjj_adult|black'],
    ]),
  );
  assert.deepEqual(body, {
    counterpart_identity_id: OTHER,
    my_side: 'student',
    relation: 'trained_under',
    started_on: '2020-01-01',
  });
});

test('a promotion proposal reads the belt picker and drops bad values', () => {
  const body = parseProposal(
    form([
      ['counterpart_identity_id', OTHER],
      ['my_side', 'teacher'],
      ['relation', 'promoted_by'],
      ['rank', 'bjj_adult|black'],
      ['promoted_on', '2018-12-01'],
      ['started_on', '2010-01-01'],
    ]),
  );
  assert.deepEqual(body, {
    counterpart_identity_id: OTHER,
    my_side: 'teacher',
    relation: 'promoted_by',
    scheme_code: 'bjj_adult',
    level_code: 'black',
    promoted_on: '2018-12-01',
  });
  const bad = parseProposal(
    form([
      ['counterpart_identity_id', 'nope'],
      ['my_side', 'boss'],
      ['relation', 'promoted_by'],
      ['rank', 'Black'],
    ]),
  );
  assert.deepEqual(bad, { my_side: 'student', relation: 'promoted_by' });
});

test('sources are a link or a citation, with an optional title', () => {
  assert.deepEqual(
    parseSource(
      form([
        ['url', ' https://example.org/a '],
        ['label', ''],
      ]),
    ),
    {
      kind: 'link',
      url: 'https://example.org/a',
    },
  );
  assert.deepEqual(
    parseSource(
      form([
        ['kind', 'citation'],
        ['citation', 'Libro, p. 3'],
        ['label', 'Libro'],
      ]),
    ),
    { kind: 'citation', citation: 'Libro, p. 3', label: 'Libro' },
  );
});

test('only the other end answers; proposers and confirmed ends can withdraw', () => {
  const pending = edge('e', 't', 's', {
    status: 'pending',
    teacher_confirmed: false,
    student_confirmed: true,
  });
  assert.deepEqual(actionsFor({ ...pending, my_side: 'teacher' }), ['confirm', 'reject']);
  assert.deepEqual(actionsFor({ ...pending, my_side: 'student' }), ['withdraw']);
  assert.deepEqual(actionsFor({ ...pending, my_side: null }), []);
  assert.deepEqual(actionsFor(edge('e', 't', 's', { my_side: 'teacher' })), ['withdraw']);
  assert.deepEqual(actionsFor(edge('e', 't', 's', { status: 'rejected', my_side: 'teacher' })), []);
});

test('levels go up to teachers and down to students, each person once', () => {
  const edges = [
    edge('1', 'master', 'inst'),
    edge('2', 'inst', 'me'),
    edge('3', 'me', 'kid'),
    edge('4', 'master', 'me', { relation: 'promoted_by' }),
    edge('5', 'old', 'master'),
    edge('6', 'x', 'me', { status: 'pending' }),
  ];
  const { up, down } = lineageLevels('me', edges);
  assert.deepEqual(
    up.map((l) => l.people.map((p) => p.person.identity_id)),
    [['inst', 'master'], ['old']],
  );
  assert.deepEqual(
    up[0].people.find((p) => p.person.identity_id === 'master').edges.map((e) => e.edge_id),
    ['4'],
  );
  assert.deepEqual(
    down.map((l) => l.people.map((p) => p.person.identity_id)),
    [['kid']],
  );
  // A cycle (never returned by the API) does not loop.
  const loop = lineageLevels('a', [edge('1', 'a', 'b'), edge('2', 'b', 'a')]);
  assert.equal(loop.down.length, 1);
  assert.equal(loop.up.length, 1);
});
