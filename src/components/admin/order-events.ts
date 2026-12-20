export type OrderEventsHandle = { stop: () => void };

/**
 * Kitchen wake channel. EventSource uses staff cookies (no custom headers).
 * Each `kitchen` event should call poller.wake(). Browser reconnect handles drops;
 * the timed order poller remains the offline fallback.
 */
export function connectOrderEvents(options: {
  url?: string;
  onEvent: () => void;
  EventSourceImpl?: typeof EventSource;
}): OrderEventsHandle {
  const EventSourceImpl = options.EventSourceImpl ?? EventSource;
  const source = new EventSourceImpl(options.url ?? '/api/admin/orders/events');
  let stopped = false;
  source.addEventListener('kitchen', () => {
    if (!stopped) options.onEvent();
  });
  return {
    stop() {
      stopped = true;
      source.close();
    },
  };
}
