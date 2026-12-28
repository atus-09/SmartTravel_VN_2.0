import { useCallback, useEffect, useState } from 'react';
import { useAppPreferences } from '../../app/providers/AppPreferences';
import type { Page, Resource, TravelClient } from '../../shared/api';
import {
  classifyFestivalTiming,
  formatScheduleRange,
  getMonthRangeInclusive,
  safeFestivalSourceUrl,
  type FestivalSchedule,
} from '../../shared/festivals/festivalDateUtils';
import { EmptyState, ErrorState } from '../../shared/patterns';
import { Badge, Button, Card, CardContent, Icon, Skeleton } from '../../shared/ui';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../shared/ui/Dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../shared/ui/Select';

export interface UpcomingFestivalsSectionProps {
  travel: TravelClient;
  destinations: Resource[];
  initialFestivalId?: string | null;
  onSelectPlace?: (placeId: string) => void;
}

function getFestivalIdFromSearch(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('festival');
  return raw && raw.trim() ? raw.trim() : null;
}

export function UpcomingFestivalsSection({
  travel,
  destinations,
  initialFestivalId,
}: UpcomingFestivalsSectionProps) {
  const { locale, text } = useAppPreferences();
  const [destinationId, setDestinationId] = useState<string>('ALL');
  const [monthFilter, setMonthFilter] = useState<string>('ALL');
  const [items, setItems] = useState<Resource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detailFestival, setDetailFestival] = useState<Resource | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailOpen, setDetailOpen] = useState(false);

  const monthOptions = (() => {
    const now = new Date();
    const list: Array<{ value: string; labelVi: string; labelEn: string }> = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth() + 1;
      list.push({
        value: `${y}-${String(m).padStart(2, '0')}`,
        labelVi: `Tháng ${m}/${y}`,
        labelEn: `${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${y}`,
      });
    }
    return list;
  })();

  const loadFestivals = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ limit: '12' });
      if (destinationId !== 'ALL') params.set('destinationId', destinationId);
      if (monthFilter !== 'ALL') {
        const [yStr, mStr] = monthFilter.split('-');
        const range = getMonthRangeInclusive(Number(yStr), Number(mStr));
        params.set('from', range.from);
        params.set('to', range.to);
      }
      const page = await travel.read<Page>('catalog', `/festivals?${params.toString()}`);
      setItems(page.items ?? []);
    } catch (err) {
      setError((err as Error).message || text('Không thể tải danh sách lễ hội.', 'Could not load festivals.'));
    } finally {
      setLoading(false);
    }
  }, [travel, destinationId, monthFilter, text]);

  useEffect(() => {
    void loadFestivals();
  }, [loadFestivals]);

  const openDetailById = useCallback(
    async (festivalId: string) => {
      setDetailOpen(true);
      setDetailLoading(true);
      setDetailError('');
      setDetailFestival(null);
      try {
        const detail = await travel.read<Resource>('catalog', `/festivals/${encodeURIComponent(festivalId)}`);
        setDetailFestival(detail);
      } catch (err) {
        setDetailError(
          (err as Error).message || text('Không tìm thấy thông tin lễ hội.', 'Festival details unavailable.'),
        );
      } finally {
        setDetailLoading(false);
      }
    },
    [travel, text],
  );

  useEffect(() => {
    const deepId = initialFestivalId ?? getFestivalIdFromSearch();
    if (deepId) void openDetailById(deepId);
  }, [initialFestivalId, openDetailById]);

  const renderSchedules = (raw: unknown) => {
    const list = Array.isArray(raw) ? (raw as FestivalSchedule[]) : [];
    if (list.length === 0) return null;
    return (
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] text-[var(--color-text-secondary)]">
        {list.map((s, idx) => (
          <li key={s.schedule_id ?? idx} className="flex flex-wrap items-center gap-2">
            <Icon name="clock" size={14} className="shrink-0" />
            <span>{formatScheduleRange(s, locale)}</span>
            {s.status === 'CANCELLED' && (
              <Badge variant="danger">{text('Đã hủy đợt', 'Cancelled')}</Badge>
            )}
          </li>
        ))}
      </ul>
    );
  };

  const detailSchedules = Array.isArray(detailFestival?.schedules)
    ? (detailFestival.schedules as FestivalSchedule[])
    : [];
  const detailSourceUrl = safeFestivalSourceUrl(detailFestival?.source_url);
  const detailCancelled = detailFestival?.status === 'CANCELLED';

  return (
    <section
      data-testid="upcoming-festivals-section"
      aria-labelledby="upcoming-festivals-title"
      className="border-t border-[var(--color-border)] bg-[var(--color-background)] py-10"
    >
      <div className="st-container flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--color-link)]">
              {text('Sự kiện & Văn hóa', 'Events & Culture')}
            </span>
            <h2
              id="upcoming-festivals-title"
              className="m-0 text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--color-heading)]"
            >
              {text('Lễ hội sắp diễn ra', 'Upcoming festivals')}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-[180px]">
              <Select value={destinationId} onValueChange={setDestinationId}>
                <SelectTrigger aria-label={text('Lọc theo khu vực', 'Filter by area')} data-testid="festival-dest-filter">
                  <SelectValue placeholder={text('Mọi khu vực', 'All areas')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">{text('Mọi khu vực', 'All areas')}</SelectItem>
                  {destinations.map(dest => {
                    const id = String(dest.destination_id ?? dest.id);
                    return (
                      <SelectItem key={id} value={id}>
                        {String(dest.name ?? dest.name_vi ?? id)}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
            <div className="w-[160px]">
              <Select value={monthFilter} onValueChange={setMonthFilter}>
                <SelectTrigger aria-label={text('Lọc theo tháng', 'Filter by month')} data-testid="festival-month-filter">
                  <SelectValue placeholder={text('Mọi tháng', 'All months')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">{text('Mọi tháng', 'All months')}</SelectItem>
                  {monthOptions.map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {locale === 'en' ? opt.labelEn : opt.labelVi}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {loading && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Skeleton className="h-36 w-full rounded-[16px]" />
            <Skeleton className="h-36 w-full rounded-[16px]" />
            <Skeleton className="h-36 w-full rounded-[16px]" />
          </div>
        )}

        {!loading && error && <ErrorState message={error} onRetry={() => void loadFestivals()} />}

        {!loading && !error && items.length === 0 && (
          <EmptyState
            icon="calendar"
            title={text('Chưa có lễ hội phù hợp', 'No matching festivals')}
            description={text(
              'Thử chọn khu vực hoặc tháng khác để xem lịch lễ hội.',
              'Try another area or month to browse upcoming festivals.',
            )}
          />
        )}

        {!loading && !error && items.length > 0 && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map(item => {
              const id = String(item.festival_id ?? item.offering_id ?? item.id);
              const schedules = Array.isArray(item.schedules) ? (item.schedules as FestivalSchedule[]) : [];
              const timing = classifyFestivalTiming(schedules, String(item.status ?? 'PUBLISHED'));
              const needsVerify = item.match_confidence === 'NEEDS_VERIFICATION';
              return (
                <Card key={id} kind="panel" data-testid="festival-card">
                  <CardContent className="flex h-full flex-col gap-3 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={timing === 'ONGOING' ? 'success' : 'info'}>
                        {timing === 'ONGOING'
                          ? text('Đang diễn ra', 'Ongoing')
                          : text('Sắp diễn ra', 'Upcoming')}
                      </Badge>
                      {needsVerify && (
                        <span data-testid="festival-needs-verify">
                          <Badge variant="warning">
                            {text('Cần xác minh phạm vi', 'Verify scope')}
                          </Badge>
                        </span>
                      )}
                    </div>
                    <h3 className="m-0 text-[16px] leading-[22px] font-bold text-[var(--color-heading)]">
                      {String(item.name ?? item.name_vi ?? '')}
                    </h3>
                    {(item.place_name || item.destination_name) ? (
                      <p className="m-0 flex items-center gap-1.5 text-[13px] text-[var(--color-text-secondary)]">
                        <Icon name="pin" size={14} className="shrink-0" />
                        <span>{String(item.place_name ?? item.destination_name)}</span>
                      </p>
                    ) : null}
                    {renderSchedules(schedules.slice(0, 2))}
                    <div className="mt-auto pt-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void openDetailById(id)}
                      >
                        {text('Xem chi tiết', 'View details')}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent closeLabel={text('Đóng chi tiết lễ hội', 'Close festival details')} data-testid="festival-detail-dialog">
          {detailLoading && (
            <div className="flex flex-col gap-3 py-4">
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-20 w-full" />
            </div>
          )}
          {!detailLoading && detailError && (
            <ErrorState message={detailError} />
          )}
          {!detailLoading && !detailError && detailFestival && (
            <>
              <DialogHeader>
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  {detailCancelled ? (
                    <span data-testid="festival-cancelled-badge">
                      <Badge variant="danger">{text('Đã hủy', 'Cancelled')}</Badge>
                    </span>
                  ) : (
                    <Badge variant="info">{text('Lễ hội', 'Festival')}</Badge>
                  )}
                </div>
                <DialogTitle>{String(detailFestival.name ?? '')}</DialogTitle>
                {detailFestival.description ? (
                  <DialogDescription>{String(detailFestival.description)}</DialogDescription>
                ) : null}
              </DialogHeader>

              <div className="mt-4 flex flex-col gap-3 text-[14px]">
                {detailCancelled && (
                  <div
                    role="alert"
                    data-testid="festival-cancel-reason"
                    className="rounded-[12px] border border-[var(--color-border)] bg-[var(--status-error-bg)] p-3 text-[var(--status-error-fg)]"
                  >
                    <strong>{text('Lý do hủy:', 'Cancellation reason:')}</strong>{' '}
                    {String(detailFestival.cancel_reason ?? text('Chưa ghi rõ', 'Not specified'))}
                  </div>
                )}
                {detailFestival.lunar_note ? (
                  <p className="m-0 text-[var(--color-text-secondary)]">
                    <strong>{text('Ghi chú âm lịch:', 'Lunar note:')}</strong> {String(detailFestival.lunar_note)}
                  </p>
                ) : null}
                {renderSchedules(detailSchedules)}
                {detailSourceUrl && (
                  <a
                    href={detailSourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex w-fit items-center gap-1.5 text-[var(--color-link)] underline"
                  >
                    <Icon name="link" size={14} />
                    <span>{text('Nguồn chính thức', 'Official source')}</span>
                  </a>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
