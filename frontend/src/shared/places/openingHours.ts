// Pure helpers for structured opening hours, Google Maps links, and media attribution (Plan 02 Phase 5 B6).
// Zero React/DOM imports so Node --test can import directly.

export interface OpeningHourEntry {
  weekday: number;
  open: string;
  close: string;
  overnight?: boolean;
}

const WEEKDAY_LABELS_VI = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const;
const WEEKDAY_LABELS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function safeHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

function formatDayGroup(days: number[], locale: 'vi' | 'en'): string {
  const labels = locale === 'en' ? WEEKDAY_LABELS_EN : WEEKDAY_LABELS_VI;
  // Display Mon..Sun order while keeping Sunday=0 numeric convention.
  const ordered = [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (ordered.length === 7) return locale === 'en' ? 'Daily' : 'Hằng ngày';
  return ordered.map(d => labels[d] ?? String(d)).join(', ');
}

export function formatOpeningHoursDisplay(raw: unknown, locale: 'vi' | 'en'): string[] {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(raw) || raw.length === 0) return [];

  const byWindow = new Map<string, number[]>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Partial<OpeningHourEntry>;
    const day = Number(entry.weekday);
    const open = typeof entry.open === 'string' ? entry.open.trim() : '';
    const close = typeof entry.close === 'string' ? entry.close.trim() : '';
    if (!Number.isInteger(day) || day < 0 || day > 6 || !open || !close) continue;
    const suffix = entry.overnight ? (locale === 'en' ? ' (next day)' : ' (qua đêm)') : '';
    const windowKey = `${open}–${close}${suffix}`;
    const list = byWindow.get(windowKey) ?? [];
    list.push(day);
    byWindow.set(windowKey, list);
  }

  return [...byWindow.entries()].map(([windowLabel, days]) => `${formatDayGroup(days, locale)}: ${windowLabel}`);
}

export function buildGoogleMapsPlaceUrl(
  latitude: unknown,
  longitude: unknown,
  fallbackQuery?: string,
): string {
  const lat = Number(latitude);
  const lon = Number(longitude);
  const hasCoords =
    latitude !== null &&
    latitude !== undefined &&
    latitude !== '' &&
    longitude !== null &&
    longitude !== undefined &&
    longitude !== '' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180;
  if (hasCoords) {
    return `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
  }
  const q = (fallbackQuery ?? '').trim();
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : '';
}

export interface MediaAttribution {
  author: string;
  license: string;
  sourcePageUrl: string;
}

export function extractPrimaryMediaAttribution(place: Record<string, unknown>): MediaAttribution | null {
  if (Array.isArray(place.media)) {
    for (const entry of place.media) {
      if (!entry || typeof entry !== 'object') continue;
      const m = entry as Record<string, unknown>;
      const author = typeof m.author === 'string' ? m.author.trim() : '';
      const license = typeof m.license === 'string' ? m.license.trim() : '';
      const sourcePageUrl = safeHttpUrl(m.source_page_url);
      if (author || license || sourcePageUrl) {
        return { author, license, sourcePageUrl };
      }
    }
  }
  const author = typeof place.image_author === 'string' ? place.image_author.trim() : '';
  const license = typeof place.image_license === 'string' ? place.image_license.trim() : '';
  const sourcePageUrl = safeHttpUrl(place.commons_url);
  if (author || license || sourcePageUrl) {
    return { author, license, sourcePageUrl };
  }
  return null;
}
