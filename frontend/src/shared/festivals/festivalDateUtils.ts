// Pure helpers for festival schedules and Vietnam-inclusive date windows (Plan 02 Phase 6, P6-4).
// Zero React/DOM imports so Node --test can import directly.

export interface FestivalSchedule {
  schedule_id?: string;
  starts_at: string;
  ends_at: string;
  timezone?: string;
  status?: 'ACTIVE' | 'CANCELLED' | string;
  cancel_reason?: string | null;
  cancelled_at?: string | null;
}

export type FestivalTimingState = 'ONGOING' | 'UPCOMING' | 'ENDED' | 'CANCELLED';

const VN_TZ = 'Asia/Ho_Chi_Minh';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Returns inclusive Vietnam calendar bounds for a 1-indexed month (P6-4). */
export function getMonthRangeInclusive(year: number, month1to12: number): { from: string; to: string } {
  const lastDay = new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
  return {
    from: `${year}-${pad2(month1to12)}-01`,
    to: `${year}-${pad2(month1to12)}-${pad2(lastDay)}`,
  };
}

export function classifyFestivalTiming(
  schedules: FestivalSchedule[] | undefined,
  status: string | undefined,
  nowMs: number = Date.now(),
): FestivalTimingState {
  if (status === 'CANCELLED') return 'CANCELLED';
  const active = (schedules ?? []).filter(s => (s.status ?? 'ACTIVE') === 'ACTIVE');
  if (active.length === 0) return 'ENDED';
  let hasUpcoming = false;
  for (const s of active) {
    const start = Date.parse(s.starts_at);
    const end = Date.parse(s.ends_at);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (start <= nowMs && nowMs < end) return 'ONGOING';
    if (start > nowMs) hasUpcoming = true;
  }
  return hasUpcoming ? 'UPCOMING' : 'ENDED';
}

function vnDateParts(ms: number): { date: string; time: string } {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: VN_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(ms))) {
    map[part.type] = part.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  return { date: `${map.day}/${map.month}/${map.year}`, time: `${hour}:${map.minute}` };
}

function vnPrevDayDate(ms: number): string {
  return vnDateParts(ms - 1000).date;
}

export function formatScheduleRange(schedule: FestivalSchedule, locale: 'vi' | 'en'): string {
  const startMs = Date.parse(schedule.starts_at);
  const endMs = Date.parse(schedule.ends_at);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return `${schedule.starts_at} – ${schedule.ends_at}`;
  }
  const s = vnDateParts(startMs);
  const e = vnDateParts(endMs);
  // Half-open [start 00:00, next-day 00:00) represents an all-day event.
  if (s.time === '00:00' && e.time === '00:00') {
    const inclusiveEnd = vnPrevDayDate(endMs);
    const label = locale === 'en' ? 'All day' : 'Cả ngày';
    return s.date === inclusiveEnd
      ? `${s.date} (${label})`
      : `${s.date} – ${inclusiveEnd} (${label})`;
  }
  if (s.date === e.date) {
    return `${s.date}, ${s.time}–${e.time}`;
  }
  return `${s.date} ${s.time} – ${e.date} ${e.time}`;
}

export function safeFestivalSourceUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}
