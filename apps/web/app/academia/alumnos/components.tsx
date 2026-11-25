import { t, type Locale, type MessageKey } from '@mas/design';
import { REJECT_REASONS } from '../../../lib/progress';
import { decidePromotion } from './actions';

const k = (key: string) => key as MessageKey;

export function DecisionForms({
  lang,
  tenantId,
  id,
  promotion,
  back,
}: {
  lang: Locale;
  tenantId: string;
  id: string;
  promotion: { promotion_id: string; version: number };
  back: 'student' | 'pending';
}) {
  const common = (
    <>
      <input type="hidden" name="tenant_id" value={tenantId} />
      <input type="hidden" name="affiliation_id" value={id} />
      <input type="hidden" name="promotion_id" value={promotion.promotion_id} />
      <input type="hidden" name="version" value={promotion.version} />
      <input type="hidden" name="back" value={back} />
    </>
  );
  return (
    <div>
      <form action={decidePromotion} style={{ display: 'inline' }}>
        {common}
        <input type="hidden" name="decision" value="approve" />
        <button type="submit">{t(lang, 'prog.approve')}</button>
      </form>{' '}
      <form action={decidePromotion} style={{ display: 'inline' }}>
        {common}
        <input type="hidden" name="decision" value="reject" />
        <label>
          {t(lang, 'prog.rejectReason')}{' '}
          <select name="reason" defaultValue="not_ready">
            {REJECT_REASONS.map((r) => (
              <option key={r} value={r}>
                {t(lang, k(`prog.reason.${r}`))}
              </option>
            ))}
          </select>
        </label>{' '}
        <button type="submit">{t(lang, 'prog.reject')}</button>
      </form>
    </div>
  );
}
