import { INestApplication } from '@nestjs/common';
import {
  ANCHOR_SELECTOR,
  jsonRpc,
  readAnchoredRoot,
  verifyCredential,
  type AnchorRegistry,
  type CredentialBundle,
} from '@mas/vc';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Pool } from 'pg';
import request from 'supertest';
import data from '../../src/demo/demo-data.json';
import { AnchorWorker, DEFAULT_ANCHOR_OPTIONS } from '../../src/anchoring/anchor-worker';
import { JsonRpcAnchorChain } from '../../src/anchoring/chain';
import { loadAnchoringConfig } from '../../src/anchoring/config';
import { AnchorRuntime } from '../../src/anchoring/runtime';
import { deployAndPublishLocal, REGISTRY_ARTIFACT } from '../../src/anchoring/deploy-local';
import { asOwner, asRuntime, createTestApp, persona, TENANT_A } from './helpers';

/**
 * E01-04 against a real local chain: Anvil from Foundry, started here on a free port. CI installs
 * Foundry and builds the contract first; locally the suite is skipped (with a warning) when
 * anvil is not on PATH, and fails in CI instead of skipping.
 */
const anvilBin = process.env.ANVIL_BIN ?? 'anvil';
const haveAnvil = spawnSync(anvilBin, ['--version']).status === 0;
if (!haveAnvil && process.env.CI) throw new Error('anvil is required in CI (Foundry)');
if (!haveAnvil) console.warn('anvil not found: E01-04 anchoring integration tests skipped');
const describeChain = haveAnvil ? describe : describe.skip;

const RUBRIC_A = `${TENANT_A.slice(0, 2)}${data.rubric.idSuffix}`;
const MINOR_A = data.managedIdentities[0]!.id;
const STUDENT = persona('demo-student').identity!.id;

describeChain('E01-04 anchoring credentials in Merkle batches (local Anvil)', () => {
  let anvil: ChildProcess;
  let rpcUrl: string;
  let app: INestApplication;
  let pool: Pool;
  let registry: AnchorRegistry;
  const registries: string[] = [];
  const credentials: string[] = [];
  const promotions: string[] = [];
  const evaluations: string[] = [];
  const tokens: Record<string, string> = {};
  let seq = 0;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string) => ({ ...auth(p), 'X-Tenant-Id': TENANT_A });
  const key = () => `anchor-test-${Date.now()}-${++seq}`;
  const rpc = <T>(method: string, params: unknown[] = []) => jsonRpc<T>(rpcUrl, method, params);
  const options = {
    ...DEFAULT_ANCHOR_OPTIONS,
    batchWaitMs: 0,
    confirmations: 2,
    reconcileEveryMs: 0,
  };
  const worker = async () =>
    new AnchorWorker(pool, await JsonRpcAnchorChain.local(registry, rpcUrl), options);
  const batchOf = async (credentialId: string) =>
    (
      await asOwner((c) =>
        c.query(
          `SELECT b.* FROM anchor_batch b JOIN credential_anchor ca ON ca.batch_id = b.id
            WHERE ca.credential_id = $1`,
          [credentialId],
        ),
      )
    ).rows[0];
  const exportAs = async (p: string, id: string) =>
    (await http().get(`/v1/me/credentials/${id}/export`).set(auth(p)).expect(200))
      .body as CredentialBundle;
  const verifyBundle = (bundle: CredentialBundle, override: Partial<CredentialBundle> = {}) => {
    const b = { ...bundle, ...override };
    return verifyCredential(b.credential, {
      trustedKeys: b.issuerKeys,
      anchorProof: b.anchor,
      anchorRegistries: b.anchorRegistries,
      lookupRoot: (reg, batchId) => readAnchoredRoot(reg, rpcUrl, batchId),
    });
  };
  // A registry left by an earlier local run at the same address stays active and is not ours to
  // clean up; only registries this suite publishes are removed afterwards.
  const publish = async () => {
    const deployed = await asOwner((c) => deployAndPublishLocal(c, rpcUrl, rpcUrl, 'test'));
    if (deployed.outcome === 'published') registries.push(deployed.contract);
    registry = { network: deployed.network, contract: deployed.contract, kind: 'local', rpcUrl };
  };

  beforeAll(async () => {
    if (!process.env.ISSUER_SIGNING_KEY) throw new Error('ISSUER_SIGNING_KEY is required');
    if (!existsSync(REGISTRY_ARTIFACT)) throw new Error('run `forge build` in contracts/ first');
    const port = 18545 + Math.floor(Math.random() * 1000);
    rpcUrl = `http://127.0.0.1:${port}`;
    anvil = spawn(anvilBin, ['--port', String(port), '--silent'], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) {
      try {
        await rpc('eth_chainId');
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    await publish();
    pool = new Pool({ connectionString: process.env.DATABASE_WORKER_URL, max: 2 });
    app = await createTestApp(undefined, { ISSUER_SIGNING_KEY: process.env.ISSUER_SIGNING_KEY });
    for (const p of [
      'demo-student',
      'demo-instructor',
      'demo-master',
      'demo-guardian',
      'demo-other',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;

    // Two credentials: the seeded graduation of the student and a new one for the minor.
    const seeded = (
      await asOwner((c) =>
        c.query(
          `SELECT id FROM promotion WHERE identity_id = $1 AND status = 'approved'
            ORDER BY decided_at LIMIT 1`,
          [STUDENT],
        ),
      )
    ).rows[0].id as string;
    promotions.push(seeded);
    credentials.push(
      (
        await http()
          .post(`/v1/promotions/${seeded}/credential`)
          .set(staff('demo-master'))
          .expect(201)
      ).body.credential_id,
    );
    const minorAf = (
      await asOwner((c) =>
        c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
          TENANT_A,
          MINOR_A,
        ]),
      )
    ).rows[0].id as string;
    const criteria = (
      await http().get(`/v1/rubrics/${RUBRIC_A}`).set(staff('demo-instructor')).expect(200)
    ).body.criteria.map((c: { criterion_id: string }) => c.criterion_id);
    const ev = await http()
      .post('/v1/evaluations')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({
        affiliation_id: minorAf,
        rubric_id: RUBRIC_A,
        scores: criteria.map((c: string) => ({ criterion_id: c, score: 4 })),
        recommendation: 'ready',
      })
      .expect(201);
    evaluations.push(ev.body.evaluation_id);
    await http()
      .post(`/v1/evaluations/${ev.body.evaluation_id}/decision`)
      .set(staff('demo-master'))
      .send({ decision: 'approve', expected_version: ev.body.version })
      .expect(200);
    const proposed = await http()
      .post('/v1/promotions')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({
        affiliation_id: minorAf,
        evaluation_id: ev.body.evaluation_id,
        scheme_code: 'bjj_youth',
        level_code: 'grey_white',
      })
      .expect(201);
    promotions.push(proposed.body.promotion_id);
    await http()
      .post(`/v1/promotions/${proposed.body.promotion_id}/decision`)
      .set(staff('demo-master'))
      .send({ decision: 'approve', expected_version: 1 })
      .expect(200);
    credentials.push(
      (
        await http()
          .post(`/v1/promotions/${proposed.body.promotion_id}/credential`)
          .set(staff('demo-master'))
          .expect(201)
      ).body.credential_id,
    );
  });

  afterAll(async () => {
    await asOwner(async (c) => {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.demo_reset', 'on', true)");
      await c.query('DELETE FROM credential_anchor WHERE credential_id = ANY($1)', [credentials]);
      await c.query(
        'DELETE FROM anchor_batch b WHERE NOT EXISTS (SELECT 1 FROM credential_anchor ca WHERE ca.batch_id = b.id)',
      );
      await c.query('DELETE FROM anchor_registry WHERE contract = ANY($1)', [registries]);
      await c.query('DELETE FROM credential WHERE id = ANY($1)', [credentials]);
      const created = promotions.slice(1);
      await c.query('DELETE FROM rank_record WHERE promotion_id = ANY($1)', [created]);
      await c.query('DELETE FROM promotion WHERE id = ANY($1)', [created]);
      await c.query('DELETE FROM evaluation_private WHERE evaluation_id = ANY($1)', [evaluations]);
      await c.query('ALTER TABLE evaluation_score DISABLE TRIGGER evaluation_score_append_only');
      await c.query('DELETE FROM evaluation_score WHERE evaluation_id = ANY($1)', [evaluations]);
      await c.query('ALTER TABLE evaluation_score ENABLE TRIGGER evaluation_score_append_only');
      await c.query('DELETE FROM evaluation WHERE id = ANY($1)', [evaluations]);
      await c.query('COMMIT');
    });
    await app?.close();
    await pool?.end();
    anvil?.kill();
  });

  it('batches, anchors after confirmations, and the holder proof verifies against the chain', async () => {
    const before = await http().get('/v1/me/credentials').set(auth('demo-student')).expect(200);
    expect(
      before.body.items.find((i: { credential_id: string }) => i.credential_id === credentials[0])
        .anchor_status,
    ).toBe('not_batched');

    const w = await worker();
    const first = await w.runOnce();
    expect(first.built).toBeGreaterThanOrEqual(2);
    expect(first.submitted).toBe(1);
    const batch = await batchOf(credentials[0]!);
    expect(batch.status).toBe('submitted');
    expect((await batchOf(credentials[1]!)).id).toBe(batch.id);

    // Pending proof: valid Merkle path, no chain reference yet.
    const pending = await exportAs('demo-student', credentials[0]!);
    expect(pending.anchor?.chain).toBeNull();
    expect((await verifyBundle(pending)).checks.anchor).toBe('pending');

    // One block deep is not enough with confirmations = 2.
    expect((await w.runOnce()).anchored).toBe(0);
    await rpc('evm_mine');
    expect((await w.runOnce()).anchored).toBe(1);
    const anchored = await batchOf(credentials[0]!);
    expect(anchored.status).toBe('anchored');

    // On chain there is only the selector, the random batch id and the root.
    const tx = await rpc<{ input: string }>('eth_getTransactionByHash', [anchored.tx_hash]);
    expect(tx.input).toBe(`${ANCHOR_SELECTOR}${batch.id}${batch.root}`);

    const student = await exportAs('demo-student', credentials[0]!);
    expect(student.anchor?.chain).toMatchObject({
      network: 'eip155:31337',
      kind: 'local',
      contract: registry.contract,
      txHash: anchored.tx_hash,
    });
    const ok = await verifyBundle(student);
    expect(ok.status).toBe('VERIFIED');
    expect(ok.checks.anchor).toBe('anchored');
    // The minor's credential, exported by the guardian, sits in the same batch.
    const minor = await exportAs('demo-guardian', credentials[1]!);
    expect(minor.anchor?.batchId).toBe(batch.id);
    expect((await verifyBundle(minor)).status).toBe('VERIFIED');
    // The public key list names the registry; the holder list shows the state.
    const keys = await http().get('/v1/credential-issuer/keys').expect(200);
    expect(keys.body.anchorRegistries[0]).toMatchObject({
      contract: registry.contract,
      kind: 'local',
    });
    const list = await http().get('/v1/me/credentials').set(auth('demo-student')).expect(200);
    expect(
      list.body.items.find((i: { credential_id: string }) => i.credential_id === credentials[0])
        .anchor_status,
    ).toBe('anchored');
  });

  it('tampered proofs, foreign registries and a dead chain never verify', async () => {
    const bundle = await exportAs('demo-student', credentials[0]!);
    const proof = bundle.anchor!;
    const tampered = await verifyBundle(bundle, {
      anchor: { ...proof, nonce: proof.nonce.replace(/^./, (c) => (c === '0' ? '1' : '0')) },
    });
    expect(tampered).toMatchObject({ status: 'INVALID', reasons: ['anchor_path_invalid'] });
    // Someone else's contract with the same root does not count.
    const foreign = await verifyBundle(bundle, {
      anchor: { ...proof, chain: { ...proof.chain!, contract: `0x${'12'.repeat(20)}` } },
    });
    expect(foreign).toMatchObject({ status: 'INVALID', reasons: ['anchor_registry_unknown'] });
    const down = await verifyCredential(bundle.credential, {
      trustedKeys: bundle.issuerKeys,
      anchorProof: proof,
      anchorRegistries: bundle.anchorRegistries,
      lookupRoot: (reg, id) => readAnchoredRoot(reg, 'http://127.0.0.1:9', id),
    });
    expect(down).toMatchObject({ status: 'UNKNOWN', reasons: ['anchor_lookup_unavailable'] });
    // Nobody else gets the proof.
    await http()
      .get(`/v1/me/credentials/${credentials[0]}/export`)
      .set(auth('demo-other'))
      .expect(404);
    const seen = await asRuntime({ accountId: persona('demo-other').accountId }, (c) =>
      c.query('SELECT count(*)::int AS n FROM credential_anchor WHERE credential_id = $1', [
        credentials[0],
      ]),
    );
    expect(seen.rows[0].n).toBe(0);
  });

  it('registry rotation and a simulated reorg re-anchor the same batch id; old proofs still verify', async () => {
    const before = await batchOf(credentials[0]!);
    const oldBundle = await exportAs('demo-student', credentials[0]!);
    const oldRegistry = registry;

    // Rotation: a new registry becomes active; the batch is anchored again there.
    await publish();
    const deployed = await rpc<string>('evm_snapshot');
    expect((await (await worker()).runOnce()).requeued).toBe(1);
    expect((await (await worker()).runOnce()).submitted).toBe(1);
    await rpc('evm_mine');
    expect((await (await worker()).runOnce()).anchored).toBe(1);
    const rotated = await batchOf(credentials[0]!);
    expect(rotated).toMatchObject({ id: before.id, root: before.root, status: 'anchored' });
    expect(rotated.contract).toBe(registry.contract);
    // The proof exported before still verifies against the retired (published) registry.
    expect(oldBundle.anchor?.chain?.contract).toBe(oldRegistry.contract);
    expect(
      (
        await verifyBundle(oldBundle, {
          anchorRegistries: (await http().get('/v1/credential-issuer/keys')).body.anchorRegistries,
        })
      ).status,
    ).toBe('VERIFIED');

    // Reorg: the chain rolls back to before the anchor transaction; the root vanishes.
    await rpc('evm_revert', [deployed]);
    expect(await readAnchoredRoot(registry, rpcUrl, before.id)).toBeNull();
    const reorged = await exportAs('demo-student', credentials[0]!);
    expect(await verifyBundle(reorged)).toMatchObject({
      status: 'INVALID',
      reasons: ['anchor_root_not_on_chain'],
    });
    expect((await (await worker()).runOnce()).requeued).toBe(1);
    expect((await batchOf(credentials[0]!)).last_error).toBe('root_vanished');
    expect((await (await worker()).runOnce()).submitted).toBe(1);
    await rpc('evm_mine');
    expect((await (await worker()).runOnce()).anchored).toBe(1);
    expect(await readAnchoredRoot(registry, rpcUrl, before.id)).toBe(before.root);
    expect((await verifyBundle(await exportAs('demo-student', credentials[0]!))).status).toBe(
      'VERIFIED',
    );
  });

  it('a running worker follows rotations and a chain reset without a restart', async () => {
    const runtime = new AnchorRuntime(
      pool,
      loadAnchoringConfig({
        CREDENTIAL_ANCHORING: 'local',
        ANCHOR_RPC_URL: rpcUrl,
        ANCHOR_BATCH_WAIT_MS: '0',
        ANCHOR_CONFIRMATIONS: '1',
      }),
    );
    const before = await batchOf(credentials[0]!);
    // The same runtime instance, before and after a rotation.
    await runtime.runOnce();
    await publish();
    expect((await runtime.runOnce())?.requeued).toBe(1);
    await runtime.runOnce();
    expect(await batchOf(credentials[0]!)).toMatchObject({
      id: before.id,
      status: 'anchored',
      contract: registry.contract,
    });

    // Local chain reset: Anvil forgets everything and redeploys reuse the addresses of the first
    // deployments (same account, nonce 0, 1, ...). Publishing must neither fail on the primary
    // key nor revive a retired registry: retired addresses are skipped, the active one is kept.
    await rpc('anvil_reset', []);
    const retired = (
      await asOwner((c) =>
        c.query('SELECT contract FROM anchor_registry WHERE retired_at IS NOT NULL'),
      )
    ).rows.map((r) => r.contract as string);
    const again = await asOwner((c) => deployAndPublishLocal(c, rpcUrl, rpcUrl, 'test'));
    expect(retired).not.toContain(again.contract);
    if (again.outcome === 'published') registries.push(again.contract);
    registry = { network: again.network, contract: again.contract, kind: 'local', rpcUrl };
    expect(await readAnchoredRoot(registry, rpcUrl, before.id)).toBeNull();
    expect((await runtime.runOnce())?.requeued).toBe(1);
    await runtime.runOnce();
    await runtime.runOnce();
    expect(await readAnchoredRoot(registry, rpcUrl, before.id)).toBe(before.root);
    expect((await batchOf(credentials[0]!)).status).toBe('anchored');
  });

  it('the database keeps batches honest and the worker blind to documents', async () => {
    const b = await batchOf(credentials[0]!);
    await expect(
      asOwner((c) =>
        c.query("UPDATE anchor_batch SET root = repeat('a', 64) WHERE id = $1", [b.id]),
      ),
    ).rejects.toThrow(/fixed once built/);
    await expect(
      asOwner((c) =>
        c.query("UPDATE anchor_batch SET status = 'failed' WHERE id = $1 AND status = 'anchored'", [
          b.id,
        ]),
      ),
    ).rejects.toThrow(/cannot go from anchored to failed/);
    await expect(
      asOwner((c) =>
        c.query(`UPDATE credential_anchor SET leaf_index = 9 WHERE credential_id = $1`, [
          credentials[0],
        ]),
      ),
    ).rejects.toThrow();
    await expect(
      asOwner((c) =>
        c.query('DELETE FROM credential_anchor WHERE credential_id = $1', [credentials[0]]),
      ),
    ).rejects.toThrow(/anchor proofs are history/);
    // Mainnet chain ids are refused outright.
    await expect(
      asOwner((c) =>
        c.query(
          `INSERT INTO anchor_registry (network, contract, kind, environment)
           VALUES ('eip155:8453', $1, 'testnet', 'test')`,
          [`0x${'ab'.repeat(20)}`],
        ),
      ),
    ).rejects.toThrow(/check constraint/);
    // The worker reads digests, never the signed documents; the runtime role only reads.
    await expect(pool.query('SELECT document FROM credential LIMIT 1')).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asRuntime({ accountId: persona('demo-student').accountId }, (c) =>
        c.query(
          `INSERT INTO anchor_batch (id, scheme, root, leaf_count) VALUES ($1, 'mas-merkle-sha256/1', $1, 1)`,
          ['c'.repeat(64)],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
