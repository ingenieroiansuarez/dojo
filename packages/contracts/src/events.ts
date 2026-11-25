/** Generated from 07_API_CONTRACTS/event_catalog.json; a test keeps them identical. */
export const EVENT_DELIVERY = 'at-least-once' as const;

export const EVENT_CATALOG = {
  'affiliation.approved': { version: 1, payload_required: ['affiliation_id'] },
  'attendance.confirmed': { version: 1, payload_required: ['session_id', 'student_id'] },
  'attendance.corrected': {
    version: 1,
    payload_required: ['attendance_id', 'session_id', 'student_id'],
  },
  'promotion.approved': { version: 1, payload_required: ['promotion_id', 'student_id'] },
  'credential.signed': { version: 1, payload_required: ['credential_id'] },
  'credential.anchored': { version: 1, payload_required: ['credential_id', 'batch_id'] },
  'credential.revoked': { version: 1, payload_required: ['credential_id'] },
  'payment.succeeded': { version: 1, payload_required: ['payment_id', 'amount_minor', 'currency'] },
  'ledger.posted': { version: 1, payload_required: ['entry_id'] },
  'inventory.moved': { version: 1, payload_required: ['sku_id', 'quantity'] },
  'content.published': { version: 1, payload_required: ['version_id'] },
  'consent.revoked': { version: 1, payload_required: ['consent_id'] },
  'report.received': { version: 1, payload_required: ['report_id'] },
  'achievement.awarded': { version: 1, payload_required: ['achievement_id'] },
} as const satisfies Record<string, { version: number; payload_required: readonly string[] }>;

export type EventType = keyof typeof EVENT_CATALOG;

export function isEventType(value: unknown): value is EventType {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(EVENT_CATALOG, value);
}
