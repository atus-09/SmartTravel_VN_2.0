import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useAppPreferences } from '../../app/providers/AppPreferences';
import { useToast } from '../../app/providers/ToastProvider';
import type { Resource, TravelClient } from '../../shared/api';
import { formatScheduleRange, type FestivalSchedule } from '../../shared/festivals/festivalDateUtils';
import { DataTable } from '../../shared/patterns/DataTable';
import { ReasonRejectDialog } from '../../shared/patterns/ReasonRejectDialog';
import { Badge, Button, FormField, Input, Textarea } from '../../shared/ui';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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

interface DraftSchedule {
  schedule_id?: string;
  starts_at: string;
  ends_at: string;
  timezone: string;
  status: string;
}

function toLocalDatetimeInput(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const vnMs = d.getTime() + 7 * 60 * 60 * 1000;
  return new Date(vnMs).toISOString().slice(0, 16);
}

function fromLocalDatetimeInput(val: string): string {
  if (!val) return '';
  return `${val}:00+07:00`;
}

export function AdminFestivalsPanel({ travel }: { travel: TravelClient }) {
  const { locale, text } = useAppPreferences();
  const { showToast } = useToast();
  const [festivals, setFestivals] = useState<Resource[]>([]);
  const [places, setPlaces] = useState<Resource[]>([]);
  const [destinations, setDestinations] = useState<Resource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Resource | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [placeId, setPlaceId] = useState('NONE');
  const [destinationId, setDestinationId] = useState('NONE');
  const [sourceUrl, setSourceUrl] = useState('');
  const [lunarNote, setLunarNote] = useState('');
  const [schedules, setSchedules] = useState<DraftSchedule[]>([]);
  const [saving, setSaving] = useState(false);

  const [cancelTarget, setCancelTarget] = useState<{
    festival: Resource;
    scheduleId?: string;
  } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [offeringsPage, placesPage, destsPage] = await Promise.all([
        travel.readAll('catalog', '/admin/offerings'),
        travel.readAll('catalog', '/admin/places'),
        travel.readAll('catalog', '/admin/destinations'),
      ]);
      setFestivals((offeringsPage.items ?? []).filter(o => o.type === 'EVENT'));
      setPlaces(placesPage.items ?? []);
      setDestinations(destsPage.items ?? []);
    } catch (err) {
      setError((err as Error).message || text('Không thể tải lễ hội.', 'Could not load festivals.'));
    } finally {
      setLoading(false);
    }
  }, [travel, text]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function openCreate() {
    setEditing(null);
    setName('');
    setDescription('');
    setPlaceId('NONE');
    setDestinationId('NONE');
    setSourceUrl('');
    setLunarNote('');
    setSchedules([{ starts_at: '2027-01-05T00:00', ends_at: '2027-01-06T00:00', timezone: 'Asia/Ho_Chi_Minh', status: 'ACTIVE' }]);
    setEditorOpen(true);
  }

  function openEdit(row: Resource) {
    setEditing(row);
    setName(String(row.name ?? ''));
    setDescription(String(row.description ?? ''));
    setPlaceId(row.place_id ? String(row.place_id) : 'NONE');
    setDestinationId(row.destination_id ? String(row.destination_id) : 'NONE');
    setSourceUrl(String(row.source_url ?? ''));
    setLunarNote(String(row.lunar_note ?? ''));
    const existing = Array.isArray(row.schedules) ? (row.schedules as FestivalSchedule[]) : [];
    setSchedules(
      existing
        .filter(s => (s.status ?? 'ACTIVE') === 'ACTIVE')
        .map(s => ({
          schedule_id: s.schedule_id,
          starts_at: toLocalDatetimeInput(s.starts_at),
          ends_at: toLocalDatetimeInput(s.ends_at),
          timezone: s.timezone ?? 'Asia/Ho_Chi_Minh',
          status: s.status ?? 'ACTIVE',
        })),
    );
    setEditorOpen(true);
  }

  async function saveFestival(e: FormEvent) {
    e.preventDefault();
    if (placeId === 'NONE' && destinationId === 'NONE') {
      showToast(text('Chọn ít nhất 1 địa điểm hoặc khu vực tổ chức.', 'Select a place or destination.'), 'error');
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        type: 'EVENT',
        name: name.trim(),
        description: description.trim() || null,
        place_id: placeId === 'NONE' ? null : placeId,
        destination_id: destinationId === 'NONE' ? null : destinationId,
        source_url: sourceUrl.trim() || null,
        lunar_note: lunarNote.trim() || null,
        currency: 'VND',
        schedules: schedules
          .filter(s => s.starts_at && s.ends_at)
          .map(s => ({
            ...(s.schedule_id ? { schedule_id: s.schedule_id } : {}),
            starts_at: fromLocalDatetimeInput(s.starts_at),
            ends_at: fromLocalDatetimeInput(s.ends_at),
            timezone: s.timezone || 'Asia/Ho_Chi_Minh',
          })),
      };
      if (editing) {
        await travel.mutate(
          'catalog',
          `/admin/offerings/${encodeURIComponent(String(editing.offering_id))}`,
          payload,
          'PATCH',
          Number(editing.version ?? 1),
        );
        showToast(text('Đã cập nhật lễ hội.', 'Festival updated.'), 'success');
      } else {
        await travel.mutate('catalog', '/admin/offerings', payload, 'POST');
        showToast(text('Đã tạo bản nháp lễ hội.', 'Festival draft created.'), 'success');
      }
      setEditorOpen(false);
      await loadAll();
    } catch (err) {
      showToast((err as Error).message || text('Không lưu được lễ hội.', 'Could not save festival.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function publishFestival(row: Resource) {
    const id = String(row.offering_id);
    setBusyId(id);
    try {
      await travel.mutate(
        'catalog',
        `/admin/offerings/${encodeURIComponent(id)}`,
        { status: 'PUBLISHED' },
        'PATCH',
        Number(row.version ?? 1),
      );
      showToast(text('Đã công bố lễ hội.', 'Festival published.'), 'success');
      await loadAll();
    } catch (err) {
      showToast((err as Error).message || text('Chưa đủ điều kiện công bố.', 'Cannot publish festival yet.'), 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function cloneNextYear(row: Resource) {
    const id = String(row.offering_id);
    setBusyId(id);
    try {
      await travel.mutate('catalog', `/admin/festivals/${encodeURIComponent(id)}/clone-next-year`, {}, 'POST');
      showToast(text('Đã tạo bản nháp cho năm sau.', 'Cloned draft for next year.'), 'success');
      await loadAll();
    } catch (err) {
      showToast((err as Error).message || text('Không tạo được bản năm sau.', 'Could not clone festival.'), 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function confirmCancel(reason: string) {
    if (!cancelTarget) return;
    const { festival, scheduleId } = cancelTarget;
    const id = String(festival.offering_id);
    setBusyId(id);
    try {
      const path = scheduleId
        ? `/admin/festivals/${encodeURIComponent(id)}/schedules/${encodeURIComponent(scheduleId)}/cancel`
        : `/admin/festivals/${encodeURIComponent(id)}/cancel`;
      await travel.mutate('catalog', path, { reason }, 'POST', Number(festival.version ?? 1));
      showToast(
        scheduleId
          ? text('Đã hủy đợt diễn ra.', 'Schedule cancelled.')
          : text('Đã hủy lễ hội.', 'Festival cancelled.'),
        'success',
      );
      setCancelTarget(null);
      await loadAll();
    } catch (err) {
      showToast((err as Error).message || text('Không hủy được lễ hội.', 'Cancel failed.'), 'error');
    } finally {
      setBusyId(null);
    }
  }

  const columns = useMemo<ColumnDef<Resource, unknown>[]>(
    () => [
      {
        accessorKey: 'name',
        header: () => text('Tên lễ hội', 'Festival'),
        cell: ({ row }) => (
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold text-[var(--color-heading)]">{String(row.original.name ?? '')}</span>
            {row.original.lunar_note ? (
              <span className="text-[12px] text-[var(--color-text-secondary)]">{String(row.original.lunar_note)}</span>
            ) : null}
          </div>
        ),
      },
      {
        id: 'status',
        header: () => text('Trạng thái', 'Status'),
        cell: ({ row }) => {
          const st = String(row.original.status ?? 'DRAFT');
          const variant = st === 'PUBLISHED' ? 'success' : st === 'CANCELLED' ? 'danger' : 'neutral';
          return <Badge variant={variant}>{st}</Badge>;
        },
      },
      {
        id: 'schedules',
        header: () => text('Lịch diễn ra', 'Schedules'),
        enableSorting: false,
        cell: ({ row }) => {
          const list = Array.isArray(row.original.schedules) ? (row.original.schedules as FestivalSchedule[]) : [];
          if (list.length === 0) return <span className="text-[var(--color-text-secondary)]">—</span>;
          return (
            <div className="flex flex-col gap-1 text-[12px]">
              {list.map((s, idx) => (
                <div key={s.schedule_id ?? idx} className="flex flex-wrap items-center gap-1.5">
                  <span>{formatScheduleRange(s, locale)}</span>
                  {s.status === 'CANCELLED' ? (
                    <Badge variant="danger">{text('Hủy', 'Cancelled')}</Badge>
                  ) : (
                    s.schedule_id && row.original.status !== 'CANCELLED' && (
                      <Button
                        variant="subtle"
                        size="sm"
                        disabled={busyId === String(row.original.offering_id)}
                        onClick={() => setCancelTarget({ festival: row.original, scheduleId: s.schedule_id })}
                      >
                        {text('Hủy đợt', 'Cancel slot')}
                      </Button>
                    )
                  )}
                </div>
              ))}
            </div>
          );
        },
      },
      {
        id: 'actions',
        header: () => text('Thao tác', 'Actions'),
        enableSorting: false,
        meta: { stickyRight: true },
        cell: ({ row }) => {
          const id = String(row.original.offering_id);
          const status = String(row.original.status ?? 'DRAFT');
          const isBusy = busyId === id;
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button variant="outline" size="sm" disabled={isBusy} onClick={() => openEdit(row.original)}>
                {text('Sửa', 'Edit')}
              </Button>
              {status !== 'PUBLISHED' && status !== 'CANCELLED' && (
                <Button variant="primary" size="sm" disabled={isBusy} onClick={() => void publishFestival(row.original)}>
                  {text('Công bố', 'Publish')}
                </Button>
              )}
              {status !== 'CANCELLED' && (
                <Button variant="danger" size="sm" disabled={isBusy} onClick={() => setCancelTarget({ festival: row.original })}>
                  {text('Hủy lễ hội', 'Cancel')}
                </Button>
              )}
              <Button variant="secondary" size="sm" disabled={isBusy} onClick={() => void cloneNextYear(row.original)}>
                {text('Tạo bản cho năm sau', 'Clone for next year')}
              </Button>
            </div>
          );
        },
      },
    ],
    [locale, text, busyId],
  );

  return (
    <section data-testid="admin-festivals-panel" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="m-0 text-[20px] font-bold text-[var(--color-heading)]">
            {text('Quản lý lễ hội', 'Festival management')}
          </h2>
          <p className="m-0 text-[13px] text-[var(--color-text-secondary)]">
            {text(
              'Dùng chung bảng dịch vụ loại EVENT. Khi sửa lịch, hệ thống giữ nguyên schedule_id của mọi đợt đang hoạt động.',
              'Backed by EVENT offerings. Active schedule_ids are preserved on edits.',
            )}
          </p>
        </div>
        <Button variant="primary" size="sm" icon="plus" onClick={openCreate}>
          {text('Thêm lễ hội', 'Add festival')}
        </Button>
      </div>

      <DataTable
        data={festivals}
        columns={columns}
        ariaLabel={text('Bảng lễ hội', 'Festivals table')}
        getRowId={row => String(row.offering_id)}
        loading={loading}
        error={error}
        onRetry={() => void loadAll()}
        emptyTitle={text('Chưa có lễ hội', 'No festivals yet')}
        emptyDescription={text('Tạo bản nháp lễ hội đầu tiên để bắt đầu.', 'Create your first festival draft.')}
        testId="admin-festivals-table"
      />

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent closeLabel={text('Đóng biểu mẫu lễ hội', 'Close festival form')}>
          <DialogHeader>
            <DialogTitle>{editing ? text('Sửa lễ hội', 'Edit festival') : text('Tạo lễ hội mới', 'Create festival')}</DialogTitle>
            <DialogDescription>
              {text(
                'Để công bố cần nguồn chính thức và ít nhất 1 đợt đang hoạt động.',
                'Publishing requires an official source URL and at least one active schedule.',
              )}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={e => void saveFestival(e)} className="mt-4 flex flex-col gap-3">
            <FormField id="fest-name" label={text('Tên lễ hội', 'Festival name')} required>
              <Input id="fest-name" required value={name} onChange={e => setName(e.target.value)} />
            </FormField>
            <FormField id="fest-desc" label={text('Mô tả', 'Description')}>
              <Textarea id="fest-desc" rows={2} value={description} onChange={e => setDescription(e.target.value)} />
            </FormField>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField id="fest-place" label={text('Địa điểm tổ chức', 'Place')}>
                <Select value={placeId} onValueChange={setPlaceId}>
                  <SelectTrigger id="fest-place"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NONE">{text('Không gắn địa điểm', 'No specific place')}</SelectItem>
                    {places.map(p => (
                      <SelectItem key={String(p.place_id)} value={String(p.place_id)}>{String(p.name ?? p.name_vi ?? '')}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField id="fest-dest" label={text('Khu vực', 'Destination')}>
                <Select value={destinationId} onValueChange={setDestinationId}>
                  <SelectTrigger id="fest-dest"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NONE">{text('Không chọn khu vực', 'No destination')}</SelectItem>
                    {destinations.map(d => (
                      <SelectItem key={String(d.destination_id)} value={String(d.destination_id)}>{String(d.name ?? d.name_vi ?? '')}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            </div>
            <FormField id="fest-source" label={text('URL nguồn chính thức', 'Official source URL')}>
              <Input id="fest-source" type="url" placeholder="https://..." value={sourceUrl} onChange={e => setSourceUrl(e.target.value)} />
            </FormField>
            <FormField id="fest-lunar" label={text('Ghi chú âm lịch', 'Lunar note')}>
              <Input id="fest-lunar" placeholder="VD: 15 tháng Giêng" value={lunarNote} onChange={e => setLunarNote(e.target.value)} />
            </FormField>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <strong className="text-[13px]">{text('Các đợt diễn ra (giờ VN)', 'Schedules (VN time)')}</strong>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setSchedules(prev => [
                      ...prev,
                      { starts_at: '2027-01-05T00:00', ends_at: '2027-01-06T00:00', timezone: 'Asia/Ho_Chi_Minh', status: 'ACTIVE' },
                    ])
                  }
                >
                  {text('Thêm đợt', 'Add slot')}
                </Button>
              </div>
              {schedules.map((s, idx) => (
                <div key={s.schedule_id ?? `new-${idx}`} className="grid grid-cols-1 gap-2 rounded-[10px] border border-[var(--color-border)] p-2 sm:grid-cols-2">
                  <Input
                    type="datetime-local"
                    aria-label={text(`Bắt đầu đợt ${idx + 1}`, `Slot ${idx + 1} start`)}
                    value={s.starts_at}
                    onChange={e =>
                      setSchedules(prev => prev.map((it, i) => (i === idx ? { ...it, starts_at: e.target.value } : it)))
                    }
                  />
                  <Input
                    type="datetime-local"
                    aria-label={text(`Kết thúc đợt ${idx + 1}`, `Slot ${idx + 1} end`)}
                    value={s.ends_at}
                    onChange={e =>
                      setSchedules(prev => prev.map((it, i) => (i === idx ? { ...it, ends_at: e.target.value } : it)))
                    }
                  />
                </div>
              ))}
            </div>

            <DialogFooter>
              <Button type="button" variant="subtle" onClick={() => setEditorOpen(false)}>
                {text('Đóng', 'Close')}
              </Button>
              <Button type="submit" variant="primary" loading={saving}>
                {text('Lưu', 'Save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ReasonRejectDialog
        open={Boolean(cancelTarget)}
        onOpenChange={open => { if (!open) setCancelTarget(null); }}
        title={
          cancelTarget?.scheduleId
            ? text('Hủy đợt lễ hội', 'Cancel festival schedule')
            : text('Hủy lễ hội', 'Cancel festival')
        }
        description={text('Bắt buộc nhập lý do để lưu lịch sử và thông báo tới du khách.', 'A reason is required to keep history and inform travelers.')}
        label={text('Lý do hủy', 'Cancellation reason')}
        confirmLabel={text('Xác nhận hủy', 'Confirm cancel')}
        loading={Boolean(busyId)}
        onConfirm={confirmCancel}
      />
    </section>
  );
}
