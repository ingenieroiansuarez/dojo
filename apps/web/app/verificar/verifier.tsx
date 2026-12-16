'use client';

import { useState } from 'react';
import { formatDate, t, type Locale, type MessageKey } from '@mas/design';
import {
  readAnchoredRoot,
  verifyCredential,
  type AnchorRegistry,
  type IssuerKey,
  type VerificationResult,
} from '@mas/vc';
import { bundleKeysDiffer, MAX_INPUT_BYTES, parseInput, subjectFacts } from '../../lib/credentials';
import { rankLabel } from '../../lib/progress';

const k = (key: string) => key as MessageKey;

type Outcome =
  | { kind: 'idle' }
  | { kind: 'error'; error: 'empty' | 'too_big' | 'not_json' }
  | {
      kind: 'done';
      result: VerificationResult;
      facts: ReturnType<typeof subjectFacts>;
      foreignKeys: boolean;
    };

export function Verifier({
  lang,
  keys,
  registries,
}: {
  lang: Locale;
  keys: IssuerKey[] | null;
  registries: AnchorRegistry[] | null;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });

  async function run(input: string) {
    setBusy(true);
    try {
      const parsed = parseInput(input);
      if (!parsed.ok) {
        setOutcome({ kind: 'error', error: parsed.error });
        return;
      }
      // Only the issuer's published keys and registries are trusted, never a bundle's own.
      const result = await verifyCredential(parsed.credential, {
        trustedKeys: keys,
        anchorProof: parsed.anchor,
        anchorRegistries: registries,
        lookupRoot: async (registry, batchId) => {
          if (!registry.rpcUrl) throw new Error('no public rpc');
          return readAnchoredRoot(registry, registry.rpcUrl, batchId);
        },
      });
      setOutcome({
        kind: 'done',
        result,
        facts: result.status === 'INVALID' ? null : subjectFacts(parsed.credential),
        foreignKeys: bundleKeysDiffer(parsed.bundleKeys, keys),
      });
    } finally {
      setBusy(false);
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_INPUT_BYTES) {
      setOutcome({ kind: 'error', error: 'too_big' });
      return;
    }
    const content = await file.text();
    setText(content);
    await run(content);
  }

  return (
    <section aria-label={t(lang, 'verify.title')}>
      <form
        className="mas-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(text);
        }}
      >
        <label>
          {t(lang, 'verify.file')}
          <input
            type="file"
            accept="application/json,.json"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </label>
        <label>
          {t(lang, 'verify.paste')}
          <textarea
            className="mas-code"
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
          />
        </label>
        <button type="submit" disabled={busy}>
          {t(lang, 'verify.check')}
        </button>
      </form>
      <div aria-live="polite">
        {outcome.kind === 'error' ? (
          <p role="alert">{t(lang, k(`verify.error.${outcome.error}`))}</p>
        ) : null}
        {outcome.kind === 'done' ? (
          <div className={`mas-verify mas-verify-${outcome.result.status.toLowerCase()}`}>
            <h2>{t(lang, k(`verify.status.${outcome.result.status}`))}</h2>
            <p>{t(lang, k(`verify.explain.${outcome.result.status}`))}</p>
            {outcome.facts ? (
              <p>
                {rankLabel(lang, outcome.facts)}
                {outcome.facts.academy ? ` · ${outcome.facts.academy}` : null} ·{' '}
                {formatDate(new Date(`${outcome.facts.awardedOn}T12:00:00Z`), lang)}
              </p>
            ) : null}
            {outcome.result.environment ? <p>{t(lang, 'verify.demoIssuer')}</p> : null}
            {outcome.foreignKeys ? <p role="alert">{t(lang, 'verify.foreignKeys')}</p> : null}
            {outcome.result.reasons.length > 0 ? (
              <ul>
                {outcome.result.reasons.map((r) => (
                  <li key={r}>
                    <code>{r}</code>
                  </li>
                ))}
              </ul>
            ) : null}
            <ul>
              <li>
                {t(lang, 'verify.check.signature')}: <code>{outcome.result.checks.signature}</code>
              </li>
              <li>
                {t(lang, 'verify.check.issuerKey')}: <code>{outcome.result.checks.issuerKey}</code>
              </li>
              <li>
                {t(lang, 'verify.check.validity')}: <code>{outcome.result.checks.validity}</code>
              </li>
              <li>
                {t(lang, 'verify.check.status')}: <code>{outcome.result.checks.status}</code>
              </li>
              <li>
                {t(lang, 'verify.check.anchor')}:{' '}
                {t(lang, k(`verify.anchor.${outcome.result.checks.anchor}`))}
              </li>
            </ul>
            {outcome.result.anchor ? (
              <p>
                {outcome.result.anchor.kind === 'local'
                  ? t(lang, 'verify.anchor.local')
                  : t(lang, 'verify.anchor.testnet', {
                      network: outcome.result.anchor.network,
                    })}{' '}
                {t(lang, 'verify.anchor.tx')}: <code>{outcome.result.anchor.txHash}</code>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
