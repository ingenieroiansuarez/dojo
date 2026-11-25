import type { OutboxConsumer } from './outbox-relay';

/**
 * Notification adapter in simulated mode (architecture.md "Push/email adapter"; costs.md: no
 * paid provider). Emits one structured line per event with ids only, never payload contents.
 */
export function simulatedNotifications(sink: (line: string) => void): OutboxConsumer {
  return {
    name: 'notifications.simulated',
    handles: ['affiliation.approved'],
    async handle(event) {
      sink(
        JSON.stringify({
          ts: new Date().toISOString(),
          msg: 'notification_simulated',
          event_id: event.id,
          type: event.event_type,
        }),
      );
    },
  };
}
