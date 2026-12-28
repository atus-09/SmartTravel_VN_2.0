import { useMemo, useState } from 'react';
import type { Resource } from '../../shared/api';
import { useAppPreferences } from '../../app/providers/AppPreferences';
import { Badge, Button, Icon } from '../../shared/ui';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../shared/ui/Select';
import { formatDateDayMonth } from './tripDateUtils';
import { rowId } from './TripMap';

export interface TripFestivalMatch {
  match_id: string;
  trip_id: string;
  trip_destination_id: string;
  destination_name?: string | null;
  festival_id: string;
  schedule_id: string;
  festival_name: string;
  place_id?: string | null;
  place_name?: string | null;
  source_url?: string | null;
  cancel_reason?: string | null;
  matched_from: string;
  matched_until: string;
  match_confidence: 'CONFIRMED' | 'NEEDS_VERIFICATION' | string;
  match_status: 'ACTIVE' | 'CANCELLED' | 'STALE' | string;
  dismissed_at?: string | null;
  added_item_id?: string | null;
}

export interface TripFestivalBannerProps {
  festivals: TripFestivalMatch[];
  catalogUnavailable: boolean;
  days: Resource[];
  activeDayId: string;
  disabled: boolean;
  onAdd: (match: TripFestivalMatch, dayId: string) => Promise<void>;
  onDismiss: (match: TripFestivalMatch) => Promise<void>;
}

function formatVnWindow(fromIso: string, untilIso: string, locale: 'vi' | 'en'): string {
  const loc = locale === 'en' ? 'en-US' : 'vi-VN';
  const fmt = new Intl.DateTimeFormat(loc, {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const from = new Date(fromIso);
  const until = new Date(untilIso);
  if (Number.isNaN(from.getTime()) || Number.isNaN(until.getTime())) return '';
  return `${fmt.format(from)} – ${fmt.format(until)}`;
}

export function TripFestivalBanner({
  festivals,
  catalogUnavailable,
  days,
  activeDayId,
  disabled,
  onAdd,
  onDismiss,
}: TripFestivalBannerProps) {
  const { locale, text } = useAppPreferences();
  const [expanded, setExpanded] = useState(true);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [selectedDayByMatch, setSelectedDayByMatch] = useState<Record<string, string>>({});

  // Hide STALE and dismissed entries from banner (P7-1, B8).
  const visible = useMemo(
    () => festivals.filter(f => f.match_status !== 'STALE' && !f.dismissed_at),
    [festivals],
  );

  // Group count headline by destination name when all active items share one, else general summary.
  const headline = useMemo(() => {
    const destNames = Array.from(
      new Set(visible.map(f => String(f.destination_name ?? '').trim()).filter(Boolean)),
    );
    if (visible.length === 0) return '';
    if (destNames.length === 1) {
      return text(
        `Có ${visible.length} lễ hội tại ${destNames[0]} trong thời gian bạn ở đó`,
        `${visible.length} festival(s) in ${destNames[0]} during your stay`,
      );
    }
    return text(
      `Có ${visible.length} lễ hội phù hợp trong chuyến đi của bạn`,
      `${visible.length} matching festival(s) during your trip`,
    );
  }, [visible, text]);

  if (visible.length === 0 && !catalogUnavailable) return null;

  const pickDefaultDay = (match: TripFestivalMatch): string => {
    const chosen = selectedDayByMatch[match.match_id];
    if (chosen && days.some(d => rowId(d) === chosen)) return chosen;
    const vnDateFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const startDate = vnDateFmt.format(new Date(match.matched_from));
    const exact = days.find(d => String(d.date ?? '') === startDate);
    if (exact) return rowId(exact);
    if (activeDayId && days.some(d => rowId(d) === activeDayId)) return activeDayId;
    return days[0] ? rowId(days[0]) : '';
  };

  return (
    <section
      data-testid="trip-festival-banner"
      aria-label={text('Lễ hội trùng thời gian chuyến đi', 'Festivals during your trip')}
      className="mx-3 mt-2 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 py-2.5 sm:mx-5 lg:mx-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Icon name="calendar" size={16} className="shrink-0 text-[var(--color-link)]" />
          {visible.length > 0 && (
            <strong
              data-testid="trip-festival-headline"
              className="text-[14px] leading-[20px] font-semibold text-[var(--color-heading)]"
            >
              {headline}
            </strong>
          )}
          {catalogUnavailable && (
            <span
              data-testid="trip-festival-unavailable"
              role="status"
              className="inline-flex items-center gap-1 rounded-full bg-[var(--status-warning-bg)] px-2 py-0.5 text-[12px] font-medium text-[var(--status-warning-fg)]"
            >
              <Icon name="warning" size={13} />
              <span>{text('Chưa kiểm tra được lễ hội', 'Could not check festivals right now')}</span>
            </span>
          )}
        </div>
        {visible.length > 0 && (
          <Button
            type="button"
            variant="subtle"
            size="sm"
            className="min-h-8 px-2 text-[12px]"
            aria-expanded={expanded}
            onClick={() => setExpanded(v => !v)}
          >
            {expanded ? text('Thu gọn', 'Hide') : text('Xem chi tiết', 'Show')}
          </Button>
        )}
      </div>

      {expanded && visible.length > 0 && (
        <ul className="m-0 mt-2.5 flex list-none flex-col gap-2 p-0">
          {visible.map(match => {
            const isCancelled = match.match_status === 'CANCELLED';
            const isAdded = Boolean(match.added_item_id);
            const hasPlace = Boolean(match.place_id && match.place_id.trim());
            const isBusy = pendingId === match.match_id;
            const targetDayId = pickDefaultDay(match);
            const windowLabel = formatVnWindow(match.matched_from, match.matched_until, locale);

            return (
              <li
                key={match.match_id}
                data-testid="trip-festival-item"
                data-match-id={match.match_id}
                className="flex flex-col gap-2 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-2.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[14px] font-semibold text-[var(--color-heading)]">
                      {match.festival_name}
                    </span>
                    {match.match_confidence === 'NEEDS_VERIFICATION' && (
                      <span data-testid="trip-festival-needs-verify">
                        <Badge variant="warning">{text('Cần xác minh', 'Needs verification')}</Badge>
                      </span>
                    )}
                    {isCancelled && (
                      <span data-testid="trip-festival-cancelled">
                        <Badge variant="danger">{text('Đã hủy', 'Cancelled')}</Badge>
                      </span>
                    )}
                    {isAdded && (
                      <span data-testid="trip-festival-added">
                        <Badge variant="success">{text('Đã thêm', 'Added')}</Badge>
                      </span>
                    )}
                  </div>
                  <p className="m-0 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] leading-[18px] text-[var(--color-text-secondary)]">
                    <span className="tabular-nums">{windowLabel}</span>
                    {match.place_name && <span>· {match.place_name}</span>}
                    {match.destination_name && <span>· {match.destination_name}</span>}
                    {isCancelled && match.cancel_reason && (
                      <span className="text-[var(--status-error-fg)]">· {match.cancel_reason}</span>
                    )}
                    {!hasPlace && !isCancelled && (
                      <span>· {text('Chưa có địa điểm cụ thể', 'Venue pending')}</span>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                  {!isCancelled && hasPlace && !isAdded && days.length > 0 && (
                    <Select
                      value={targetDayId}
                      onValueChange={val =>
                        setSelectedDayByMatch(prev => ({ ...prev, [match.match_id]: val }))
                      }
                      disabled={disabled || isBusy}
                    >
                      <SelectTrigger
                        className="min-h-8 w-[148px] text-[12px]"
                        aria-label={text('Chọn ngày thêm lễ hội', 'Choose day to add festival')}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {days.map((d, idx) => {
                          const id = rowId(d);
                          return (
                            <SelectItem key={id} value={id}>
                              {text(
                                `Ngày ${idx + 1} · ${formatDateDayMonth(d.date, locale)}`,
                                `Day ${idx + 1} · ${formatDateDayMonth(d.date, locale)}`,
                              )}
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  )}
                  {!isCancelled && hasPlace && !isAdded && (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      className="min-h-8 text-[12px]"
                      data-testid="trip-festival-add-btn"
                      disabled={disabled || isBusy || !targetDayId}
                      onClick={() => {
                        setPendingId(match.match_id);
                        void onAdd(match, targetDayId).finally(() => setPendingId(null));
                      }}
                    >
                      <Icon name="plus" size={14} />
                      <span>{text('Thêm vào lịch trình', 'Add to itinerary')}</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-8 text-[12px]"
                    data-testid="trip-festival-dismiss-btn"
                    disabled={disabled || isBusy}
                    onClick={() => {
                      setPendingId(match.match_id);
                      void onDismiss(match).finally(() => setPendingId(null));
                    }}
                  >
                    {text('Bỏ qua', 'Dismiss')}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
