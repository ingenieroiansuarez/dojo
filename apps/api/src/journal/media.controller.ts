import { createHash } from 'node:crypto';
import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import type { TenantContext } from '@mas/contracts';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { Actor, Roles } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DatabaseService } from '../db/database.service';
import { AuditService } from '../platform/audit.service';
import { TEACHING } from '../progress/shared';
import { StorageService, subjectOwner } from '../storage/storage.service';
import { guarded } from './journal.controller';
import {
  checkMedia,
  MEDIA_LIMITS,
  MEDIA_TYPES,
  mediaSpec,
  MediaRejected,
  type MediaKind,
} from './media';

export interface JournalMedia {
  media_id: string;
  entry_id: string;
  kind: MediaKind;
  content_type: string;
  byte_size: number;
  created_at: string;
}

const MEDIA_SELECT = `SELECT m.id AS media_id, m.entry_id, m.kind, m.content_type, m.byte_size,
                             m.created_at, m.storage_key, m.identity_id, m.sha256
                        FROM journal_media m`;
type MediaRow = Omit<JournalMedia, 'created_at'> & {
  created_at: Date;
  storage_key: string;
  identity_id: string;
  sha256: string;
};
const pub = (r: MediaRow): JournalMedia => ({
  media_id: r.media_id,
  entry_id: r.entry_id,
  kind: r.kind,
  content_type: r.content_type,
  byte_size: r.byte_size,
  created_at: r.created_at.toISOString(),
});

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/mp4': 'm4a',
  'audio/webm': 'weba',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

/** Reads the raw request body, refusing anything over `limit` bytes. */
export async function readBody(req: Request, limit: number): Promise<Buffer> {
  if (!Number.isInteger(limit) || limit <= 0) throw tooLarge(0);
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw tooLarge(limit);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw tooLarge(limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function tooLarge(limit: number): ProblemException {
  return new ProblemException(
    HttpStatus.PAYLOAD_TOO_LARGE,
    'Media too large',
    `at most ${Math.floor(limit / 1048576)} MB for this type`,
  );
}

function rejected(e: MediaRejected, limit = 0): ProblemException {
  if (e.reason === 'type')
    return new ProblemException(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      'Unsupported media type',
      `Content-Type: ${Object.keys(MEDIA_TYPES).join(', ')}`,
    );
  if (e.reason === 'too_large') return tooLarge(limit);
  return new ProblemException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'Invalid media',
    e.reason === 'empty' ? 'empty body' : 'the file is not the type it claims to be',
  );
}

/** Sends stored bytes so a browser never runs them: exact type, no sniffing, no scripts. */
function send(res: Response, row: MediaRow, bytes: Buffer): void {
  res
    .status(200)
    .set({
      'Content-Type': row.content_type,
      'Content-Length': String(bytes.length),
      'Content-Disposition': `inline; filename="${row.media_id}.${EXT[row.content_type] ?? 'bin'}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    })
    .end(bytes);
}

/**
 * D03-07 subject side (no tenant context): the holder, or a minor's guardian, attaches photos,
 * voice notes and short videos to their own entries. The client names the medium's id, so a
 * retried upload of the same file is answered with what is already stored. Adding or removing a
 * medium is an edit: the entry's version moves on, so an earlier validation no longer applies.
 */
@Controller('v1/me/journal/:id/media')
export class MyJournalMediaController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Put(':mediaId')
  async upload(
    @Param('id', new ParseUUIDPipe({ version: '4' })) entryId: string,
    @Param('mediaId', new ParseUUIDPipe({ version: '4' })) mediaId: string,
    @Actor() actor: { accountId: string },
    @Req() req: Request & WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<JournalMedia> {
    this.enabled();
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    // Own properties only: `constructor` or `__proto__` must not reach readBody without a limit.
    const spec = mediaSpec(type);
    if (!spec) throw rejected(new MediaRejected('type'));
    let checked;
    try {
      checked = checkMedia(type, await readBody(req, MEDIA_LIMITS[spec.kind]));
    } catch (e) {
      if (e instanceof MediaRejected) throw rejected(e, MEDIA_LIMITS[spec.kind]);
      throw e;
    }
    const sha256 = createHash('sha256').update(checked.bytes).digest('hex');
    let written: { key: string; owner: ReturnType<typeof subjectOwner> } | null = null;
    try {
      const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
        const prior = (await c.query<MediaRow>(`${MEDIA_SELECT} WHERE m.id = $1`, [mediaId]))
          .rows[0];
        if (prior) {
          if (prior.entry_id !== entryId || prior.sha256 !== sha256)
            throw new ProblemException(HttpStatus.CONFLICT, 'Media id already used');
          return { created: false, body: pub(prior) };
        }
        const entry = await this.lockEntry(c, entryId, actor.accountId);
        const owner = subjectOwner(entry.identity_id);
        const key = this.storage.newKey(owner, 'journal-media');
        const row = await guarded(c, 'media_insert', async () => {
          return (
            await c.query<MediaRow>(
              `WITH m AS (
                 INSERT INTO journal_media (id, entry_id, identity_id, kind, content_type,
                                            byte_size, sha256, storage_key, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *)
               SELECT m.id AS media_id, m.entry_id, m.kind, m.content_type, m.byte_size,
                      m.created_at, m.storage_key, m.identity_id, m.sha256 FROM m`,
              [
                mediaId,
                entryId,
                entry.identity_id,
                checked.kind,
                checked.contentType,
                checked.bytes.length,
                sha256,
                key,
                actor.accountId,
              ],
            )
          ).rows[0]!;
        });
        await this.record(c, actor.accountId, entry.identity_id, 'journal.media_added', req, {
          entry_id: entryId,
          media_id: mediaId,
          kind: checked.kind,
          byte_size: checked.bytes.length,
        });
        // Written last, inside the transaction: if the write fails, the row is rolled back.
        await this.storage.put(
          this.storage.sign({ owner, key, op: 'put' }, 60),
          owner,
          checked.bytes,
          MEDIA_LIMITS[checked.kind],
        );
        written = { key, owner };
        return { created: true, body: pub(row) };
      });
      res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
      return out.body;
    } catch (e) {
      // The transaction did not commit: the bytes must not outlive their row.
      const w = written as { key: string; owner: ReturnType<typeof subjectOwner> } | null;
      if (w) await this.storage.remove(w.key, w.owner);
      throw e;
    }
  }

  @Get(':mediaId')
  async download(
    @Param('id', new ParseUUIDPipe({ version: '4' })) entryId: string,
    @Param('mediaId', new ParseUUIDPipe({ version: '4' })) mediaId: string,
    @Actor() actor: { accountId: string },
    @Res() res: Response,
  ): Promise<void> {
    this.enabled();
    const row = await this.db.withContext({ accountId: actor.accountId }, (c) =>
      findMedia(c, entryId, mediaId),
    );
    send(res, row, await readStored(this.storage, row));
  }

  @Delete(':mediaId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id', new ParseUUIDPipe({ version: '4' })) entryId: string,
    @Param('mediaId', new ParseUUIDPipe({ version: '4' })) mediaId: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<void> {
    this.enabled();
    const gone = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const row = await findMedia(c, entryId, mediaId);
      await this.lockEntry(c, entryId, actor.accountId);
      await guarded(c, 'media_delete', () =>
        c.query('DELETE FROM journal_media WHERE id = $1', [mediaId]),
      );
      await this.record(c, actor.accountId, row.identity_id, 'journal.media_removed', req, {
        entry_id: entryId,
        media_id: mediaId,
        kind: row.kind,
      });
      return row;
    });
    await this.storage.remove(gone.storage_key, subjectOwner(gone.identity_id));
  }

  private enabled(): void {
    if (!this.config.journalMedia) throw new ProblemException(HttpStatus.NOT_FOUND, 'Not found');
  }

  /** Locks the entry and moves its version on: media are part of what a validation covers. */
  private async lockEntry(
    c: PoolClient,
    entryId: string,
    accountId: string,
  ): Promise<{ identity_id: string }> {
    const entry = (
      await c.query<{ identity_id: string }>(
        'SELECT identity_id FROM journal_entry WHERE id = $1 FOR UPDATE',
        [entryId],
      )
    ).rows[0];
    if (!entry) throw new ProblemException(HttpStatus.NOT_FOUND, 'Entry not found');
    await c.query(
      `UPDATE journal_entry SET updated_by = $2, updated_at = now(), version = version + 1
        WHERE id = $1`,
      [entryId, accountId],
    );
    return entry;
  }

  private record(
    c: PoolClient,
    accountId: string,
    identityId: string,
    action: `journal.${string}`,
    req: WithRequestId,
    details: Record<string, string | number | boolean>,
  ): Promise<void> {
    return this.audit.record(c, {
      tenantId: null,
      actorAccountId: accountId,
      action,
      resourceType: 'martial_identity',
      resourceId: identityId,
      requestId: req.requestId,
      outcome: 'succeeded',
      details,
    });
  }
}

async function findMedia(c: PoolClient, entryId: string, mediaId: string): Promise<MediaRow> {
  const row = (
    await c.query<MediaRow>(`${MEDIA_SELECT} WHERE m.id = $1 AND m.entry_id = $2`, [
      mediaId,
      entryId,
    ])
  ).rows[0];
  if (!row) throw new ProblemException(HttpStatus.NOT_FOUND, 'Media not found');
  return row;
}

async function readStored(storage: StorageService, row: MediaRow): Promise<Buffer> {
  const owner = subjectOwner(row.identity_id);
  try {
    return await storage.get(storage.sign({ owner, key: row.storage_key, op: 'get' }, 60), owner);
  } catch {
    throw new ProblemException(HttpStatus.NOT_FOUND, 'Media not found');
  }
}

/** Teaching staff see the media of an entry only while it is shared with their academy (RLS). */
@Controller('v1/journal/:id/media')
export class StaffJournalMediaController {
  constructor(
    private readonly db: DatabaseService,
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get(':mediaId')
  @Roles(...TEACHING)
  async download(
    @Param('id', new ParseUUIDPipe({ version: '4' })) entryId: string,
    @Param('mediaId', new ParseUUIDPipe({ version: '4' })) mediaId: string,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Res() res: Response,
  ): Promise<void> {
    if (!this.config.journalMedia) throw new ProblemException(HttpStatus.NOT_FOUND, 'Not found');
    const row = await this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      (c) => findMedia(c, entryId, mediaId),
    );
    send(res, row, await readStored(this.storage, row));
  }
}
