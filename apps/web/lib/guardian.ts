import type { Rank } from './progress';

/** E02-04 guardian panel (D03-14 limited, US12): one summary per minor, as the API returns it. */
export interface GuardianAcademy {
  affiliation_id: string;
  academy_name: string;
  status: string;
  is_primary: boolean;
  consent: {
    consent_id: string | null;
    status: 'granted' | 'revoked' | 'expired' | 'none';
    expires_at: string | null;
    effective: boolean;
  };
}

export interface GuardianMinor {
  identity_id: string;
  display_name: string;
  academies: GuardianAcademy[];
  ranks: (Rank & { discipline_code: string; since: string | null })[];
  classes_30d: number;
  last_class_on: string | null;
  open_goals: number;
  achieved_goals: number;
  competitions: number;
  verified_competitions: number;
  shared_entries: number;
}

/**
 * What the guardian can do about an academy's consent. A live consent can always be withdrawn,
 * whatever the affiliation's state (the academy can read the minor while it is live). A new one
 * can be given for a pending request (staff approve a minor only with live consent) or an
 * approved affiliation; not for a rejected, inactive or former one.
 */
export function consentAction(a: GuardianAcademy): 'revoke' | 'grant' | null {
  if (a.consent.effective) return a.consent.consent_id ? 'revoke' : null;
  return a.status === 'requested' || a.status === 'approved' ? 'grant' : null;
}
