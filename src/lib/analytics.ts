export type AnalyticsEventName =
  | 'page_view'
  | 'room_created'
  | 'file_uploaded'
  | 'pdf_exported'
  | 'phone_joined';

export function trackEvent(
  event: AnalyticsEventName,
  meta: Record<string, string | number> = {}
) {
  try {
    const payload = JSON.stringify({
      event,
      path: window.location.pathname,
      meta,
      ts: Date.now(),
    });
    if (navigator.sendBeacon) {
      navigator.sendBeacon(
        '/api/analytics/event',
        new Blob([payload], { type: 'application/json' })
      );
    } else {
      fetch('/api/analytics/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // Non-blocking analytics
  }
}
