/**
 * E01-03: verifiable credentials for approved graduations (ADR-016, migration 0018).
 *
 * A master issuer of the tenant turns an approved promotion into a signed W3C VC 2.0
 * (Data Integrity, eddsa-jcs-2022). The holder lists and exports theirs; anyone reads the issuer
 * key history to verify independently with packages/vc or any conforming verifier.
 */
import {
  Controller,
  Get,
  HttpStatus,
  Inject,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { TenantContext } from '@mas/contracts';
import {
  canonicalBytes,
  createProof,
  sha256,
  signerFromSecretMultibase,
  toHex,
  VC_V2_CONTEXT,
  type CredentialBundle,
  type AnchorRegistry,
  type IssuerKey,
  type JsonObject,
  type Signer,
} from '@mas/vc';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import {
  loadAnchorProof,
  loadAnchorRegistries,
  type AnchorStatus,
} from '../anchoring/anchor-views';
import { Actor, Public, Roles } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DatabaseService } from '../db/database.service';
import { guarded } from '../journal/journal.controller';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';

export const CREDENTIAL_TYPE = 'MartialRankCredential';
export const BUNDLE_FORMAT = 'mas-credential-bundle/1';

export interface CredentialView {
  credential_id: string;
  promotion_id: string;
  discipline_code: string;
  scheme_code: string;
  level_code: string;
  stripes: number;
  academy_name: string;
  issued_at: string;
  verification_method: string;
  digest: string;
  document: JsonObject;
  /** E01-04: not yet in a batch, batched but not confirmed on chain, or anchored. */
  anchor_status: AnchorStatus;
}

export interface IssuerKeysView {
  issuer: string | null;
  keys: IssuerKey[];
  /** Registry contracts the issuer anchors to, with history (E01-04). */
  anchorRegistries: AnchorRegistry[];
}

/** Holds the signer built from ISSUER_SIGNING_KEY; null config means issuing is off. */
@Injectable()
export class CredentialSigner {
  private signer: Promise<Signer> | null;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.signer = config.issuerSigningKey
      ? signerFromSecretMultibase(config.issuerSigningKey)
      : null;
  }

  async get(): Promise<Signer> {
    if (!this.signer)
      throw new ProblemException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'Credential issuing is off',
        'ISSUER_SIGNING_KEY is not configured',
      );
    return this.signer;
  }
}

function seconds(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const VIEW_SQL = `
  SELECT cr.id AS credential_id, cr.promotion_id, p.discipline_code, p.scheme_code, p.level_code,
         p.stripes, a.name AS academy_name, cr.issued_at, cr.verification_method, cr.digest,
         cr.document,
         CASE WHEN b.id IS NULL THEN 'not_batched'
              WHEN b.status = 'anchored' THEN 'anchored' ELSE 'pending' END AS anchor_status
    FROM credential cr
    LEFT JOIN credential_anchor ca ON ca.credential_id = cr.id
    LEFT JOIN anchor_batch b ON b.id = ca.batch_id
    JOIN promotion p ON p.id = cr.promotion_id
    JOIN affiliation af ON af.id = p.affiliation_id
    JOIN academy a ON a.id = af.academy_id`;

async function loadCredentials(
  c: PoolClient,
  where: string,
  params: unknown[],
): Promise<CredentialView[]> {
  const { rows } = await c.query<
    Omit<CredentialView, 'issued_at' | 'document'> & { issued_at: Date; document: string }
  >(`${VIEW_SQL} ${where} ORDER BY cr.issued_at DESC, cr.id LIMIT 200`, params);
  return rows.map((r) => ({
    ...r,
    issued_at: r.issued_at.toISOString(),
    document: JSON.parse(r.document) as JsonObject,
  }));
}

/**
 * The whole key history, never truncated: every credential ever signed must find its key here, in
 * the public list and in each export. Rotations are rare (one row each), so the list stays small.
 */
export async function loadIssuerKeys(c: PoolClient): Promise<IssuerKeysView> {
  const { rows } = await c.query<{
    verification_method: string;
    issuer_did: string;
    public_key_multibase: string;
    environment: string;
    active_from: Date;
    retired_at: Date | null;
  }>(
    `SELECT verification_method, issuer_did, public_key_multibase, environment, active_from,
            retired_at
       FROM credential_issuer_key ORDER BY active_from DESC`,
  );
  const active = rows.find((r) => r.retired_at === null);
  return {
    issuer: active?.issuer_did ?? null,
    anchorRegistries: await loadAnchorRegistries(c),
    keys: rows.map((r) => ({
      verificationMethod: r.verification_method,
      publicKeyMultibase: r.public_key_multibase,
      activeFrom: r.active_from.toISOString(),
      retiredAt: r.retired_at ? r.retired_at.toISOString() : null,
      environment: r.environment,
    })),
  };
}

type StaffActor = { accountId: string; tenant: TenantContext };

/** POST /v1/promotions/:id/credential: a master issuer signs the approved promotion. */
@Controller('v1/promotions')
export class IssueCredentialController {
  constructor(
    private readonly db: DatabaseService,
    private readonly signer: CredentialSigner,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  @Post(':id/credential')
  @Roles('master_issuer')
  async issue(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CredentialView> {
    const signer = await this.signer.get();
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      // One credential per promotion: lock the promotion row so two clicks issue once.
      const p = (
        await c.query<{
          status: string;
          identity_id: string;
          discipline_code: string;
          scheme_code: string;
          level_code: string;
          stripes: number;
          decided_at: Date | null;
          academy_name: string;
          subject_account: string | null;
        }>(
          `SELECT p.status, p.identity_id, p.discipline_code, p.scheme_code, p.level_code, p.stripes,
                  p.decided_at, a.name AS academy_name, mi.account_id AS subject_account
             FROM promotion p
             JOIN affiliation af ON af.id = p.affiliation_id
             JOIN academy a ON a.id = af.academy_id
             JOIN martial_identity mi ON mi.id = p.identity_id
            WHERE p.id = $1 FOR UPDATE OF p`,
          [id],
        )
      ).rows[0];
      if (!p) throw new ProblemException(HttpStatus.NOT_FOUND, 'Promotion not found');
      const existing = await loadCredentials(c, 'WHERE cr.promotion_id = $1', [id]);
      if (existing[0]) {
        res.status(HttpStatus.OK);
        return existing[0];
      }
      if (p.status !== 'approved' || !p.decided_at)
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Not approved',
          'only an approved promotion gets a credential',
        );
      if (p.subject_account === actor.accountId)
        throw new ProblemException(HttpStatus.FORBIDDEN, 'Nobody issues their own credential');

      const key = (
        await c.query<{ verification_method: string }>(
          `SELECT verification_method FROM credential_issuer_key WHERE retired_at IS NULL`,
        )
      ).rows[0];
      if (key?.verification_method !== signer.verificationMethod)
        throw new ProblemException(
          HttpStatus.SERVICE_UNAVAILABLE,
          'Issuer key not registered',
          'the configured signing key is not the active published key; run the seed',
        );

      const credentialId = randomUUID();
      const pseudonym = randomUUID();
      const now = seconds(new Date());
      const unsigned: JsonObject = {
        '@context': [VC_V2_CONTEXT],
        id: `urn:uuid:${credentialId}`,
        type: ['VerifiableCredential', CREDENTIAL_TYPE],
        name: 'Grado marcial',
        description: 'Credencial de demostración (MAS V1), sin validez oficial.',
        issuer: { id: signer.did, name: 'MAS (demo)' },
        validFrom: now,
        credentialSubject: {
          id: `urn:uuid:${pseudonym}`,
          type: 'MartialRank',
          discipline: p.discipline_code,
          rankScheme: p.scheme_code,
          rank: p.level_code,
          stripes: p.stripes,
          awardedOn: p.decided_at.toISOString().slice(0, 10),
          awardedBy: { type: 'Academy', name: p.academy_name },
        },
      };
      const signed = await createProof(unsigned, signer, { created: now });
      const document = JSON.stringify(signed);
      const digest = toHex(await sha256(canonicalBytes(signed)));
      await guarded(c, 'credential_issue', () =>
        c.query(
          `INSERT INTO credential (id, tenant_id, promotion_id, identity_id, subject_pseudonym,
                                   verification_method, document, digest, issued_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            credentialId,
            tenantId,
            id,
            p.identity_id,
            pseudonym,
            signer.verificationMethod,
            document,
            digest,
            actor.accountId,
          ],
        ),
      );
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: 'credential.signed',
        resourceType: 'credential',
        resourceId: credentialId,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { promotion_id: id },
      });
      // E01-04 anchors signed credentials in batches; ids only.
      await this.outbox.enqueue(c, {
        tenantId,
        type: 'credential.signed',
        payload: { credential_id: credentialId },
      });
      res.status(HttpStatus.CREATED);
      return (await loadCredentials(c, 'WHERE cr.id = $1', [credentialId]))[0]!;
    });
  }
}

/** The holder's credentials, outside any tenant (or a verified guardian's view of a minor's). */
@Controller('v1/me/credentials')
export class MyCredentialsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(@Actor() actor: { accountId: string }): Promise<{ items: CredentialView[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => ({
      items: await loadCredentials(c, '', []),
    }));
  }

  /**
   * D02-14 export: the signed JSON plus the issuer key history and plain instructions, enough to
   * verify without MAS. A minor's credential is shared by the guardian, not by the minor (design.md).
   */
  @Get(':id/export')
  async export(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CredentialBundle> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const cr = (
        await c.query<{ document: string; identity_id: string; is_minor: boolean; own: boolean }>(
          `SELECT cr.document, cr.identity_id, mi.is_minor,
                  mi.account_id IS NOT DISTINCT FROM $2::uuid AS own
             FROM credential cr JOIN martial_identity mi ON mi.id = cr.identity_id
            WHERE cr.id = $1`,
          [id, actor.accountId],
        )
      ).rows[0];
      if (!cr) throw new ProblemException(HttpStatus.NOT_FOUND, 'Credential not found');
      if (cr.is_minor && cr.own)
        throw new ProblemException(
          HttpStatus.FORBIDDEN,
          'Shared by the guardian',
          "a minor's credential is exported by their verified guardian",
        );
      const keys = await loadIssuerKeys(c);
      const anchor = await loadAnchorProof(c, id);
      await this.audit.record(c, {
        tenantId: null,
        actorAccountId: actor.accountId,
        action: 'credential.exported',
        resourceType: 'martial_identity',
        resourceId: cr.identity_id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { credential_id: id },
      });
      res.setHeader('Content-Disposition', `attachment; filename="credencial-${id}.json"`);
      res.setHeader('Cache-Control', 'no-store');
      return {
        format: BUNDLE_FORMAT,
        credential: JSON.parse(cr.document) as JsonObject,
        issuerKeys: keys.keys,
        ...(anchor.proof ? { anchor: anchor.proof } : {}),
        anchorRegistries: keys.anchorRegistries,
        instructions: {
          es:
            'Credencial verificable W3C VC 2.0 firmada con Data Integrity eddsa-jcs-2022 (Ed25519). ' +
            'Para verificarla sin MAS: canonicaliza con JCS (RFC 8785) y comprueba la firma con la ' +
            'llave de issuerKeys cuyo verificationMethod coincide con proof.verificationMethod; esa ' +
            'llave debe estar activa en proof.created. Compara issuerKeys con la lista que publica el ' +
            'emisor (GET /v1/credential-issuer/keys). Herramienta de referencia: packages/vc ' +
            '(mas-vc-verify). Si trae "anchor", recalcula la raíz Merkle desde nonce, digest y path ' +
            '(SHA-256 con separadores 0x00 hoja y 0x01 nodo) y compárala con roots(batchId) del ' +
            'contrato de anchorRegistries; kind "local" es una cadena local de simulación, no una ' +
            'red pública. Emisor de demostración: sin validez oficial y sin registro de estado.',
          en:
            'W3C VC 2.0 credential signed with Data Integrity eddsa-jcs-2022 (Ed25519). To verify ' +
            'without MAS: canonicalize with JCS (RFC 8785) and check the signature with the key in ' +
            'issuerKeys whose verificationMethod matches proof.verificationMethod; that key must be ' +
            'active at proof.created. Compare issuerKeys with the list the issuer publishes ' +
            '(GET /v1/credential-issuer/keys). Reference tool: packages/vc (mas-vc-verify). If it ' +
            'has "anchor", recompute the Merkle root from nonce, digest and path (SHA-256 with ' +
            'domain bytes 0x00 leaf, 0x01 node) and compare it with roots(batchId) on the contract ' +
            'listed in anchorRegistries; kind "local" is a local simulation chain, not a public ' +
            'network. Demo issuer: no official standing, no status list yet.',
        },
      };
    });
  }
}

/** Public key history of the issuer: no session needed, so anyone can verify. */
@Controller('v1/credential-issuer')
export class IssuerKeysController {
  constructor(private readonly db: DatabaseService) {}

  @Get('keys')
  @Public()
  async keys(@Res({ passthrough: true }) res: Response): Promise<IssuerKeysView> {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return this.db.withoutActor((c) => loadIssuerKeys(c));
  }
}
