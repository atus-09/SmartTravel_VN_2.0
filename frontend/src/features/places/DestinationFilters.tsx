import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { Resource } from '../../shared/api';
import { Badge, Button, Icon, Input, Label } from '../../shared/ui';
import { Checkbox } from '../../shared/ui/Checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../shared/ui/Select';
import { useAppPreferences } from '../../app/providers/AppPreferences';
import {
  NEARBY_RADIUS_OPTIONS_KM,
  buildAreasForProvince,
  buildProvinceOptions,
  getGeoUnitId,
  hasExplorePriceFilter,
  localizedLocationName,
  searchLocationSuggestions,
  type LocationSuggestion,
} from '../../shared/location/locationSearch';
import { ALL_PRICE_UNITS, formatPriceUnitSuffix, normalizePriceUnit } from '../../shared/pricing/priceOverlap';

const ALL_SENTINEL = '__ALL__';

export interface NearbyBrowserFilter {
  latitude: number;
  longitude: number;
  radiusKm: number;
}

interface Props {
  query: string;
  onQueryChange: (value: string) => void;
  filters: Record<string, string>;
  onFiltersChange: (filters: Record<string, string>) => void;
  onRemoveFilterKey?: (key: string) => void;
  onClearQuery?: () => void;
  destinations: Resource[];
  geographicUnits: Resource[];
  places: Resource[];
  /** Unfiltered catalog used for area counts; empty while unknown, which lists areas without counts. */
  areaPlaces: Resource[];
  taxonomyLoaded: boolean;
  nearbyFilter: NearbyBrowserFilter | null;
  nearbyBusy?: boolean;
  nearbyError?: string;
  nearbyRadiusKm: number;
  onNearbyRadiusChange: (km: number) => void;
  onActivateNearby: () => void;
  onClearNearby: () => void;
  onSelectSuggestion?: (suggestion: LocationSuggestion) => void;
  appliedCount: number;
  onSubmit: (event: FormEvent) => void;
  onReset: () => void;
  busy: boolean;
}

export function DestinationFilters({
  query,
  onQueryChange,
  filters,
  onFiltersChange,
  onRemoveFilterKey,
  onClearQuery,
  destinations,
  geographicUnits,
  places,
  areaPlaces,
  taxonomyLoaded,
  nearbyFilter,
  nearbyBusy = false,
  nearbyError = '',
  nearbyRadiusKm,
  onNearbyRadiusChange,
  onActivateNearby,
  onClearNearby,
  onSelectSuggestion,
  appliedCount,
  onSubmit,
  onReset,
  busy,
}: Props) {
  const { locale, text } = useAppPreferences();
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  const update = (key: string, value: string) => onFiltersChange({ ...filters, [key]: value });
  const freeOnly = filters.freeOnly === 'true';
  const hasPriceFilter = hasExplorePriceFilter(filters);
  const provinceId = filters.geographicUnitId ?? '';
  const destinationId = filters.destinationId ?? '';

  const provinces = useMemo(
    () => buildProvinceOptions(geographicUnits, locale),
    [geographicUnits, locale],
  );

  const areas = useMemo(
    () => buildAreasForProvince(provinceId, destinations, geographicUnits, areaPlaces, locale, destinationId),
    [provinceId, destinations, geographicUnits, areaPlaces, locale, destinationId],
  );

  const suggestions = useMemo(
    () =>
      searchLocationSuggestions(query, {
        geographicUnits,
        destinations,
        places,
        locale,
        provinceId: provinceId || undefined,
        destinationId: destinationId || undefined,
        limit: 8,
      }),
    [query, geographicUnits, destinations, places, locale, provinceId, destinationId],
  );

  // Only prune invalid URL IDs AFTER taxonomy has finished loading (P2-08).
  const validProvince = provinces.some(unit => getGeoUnitId(unit) === provinceId);
  const validArea = areas.some(area => area.id === destinationId);
  useEffect(() => {
    if (!taxonomyLoaded) return;
    if (provinceId && !validProvince) {
      onFiltersChange({ ...filters, geographicUnitId: '', destinationId: '' });
    } else if (destinationId && !validArea) {
      onFiltersChange({ ...filters, destinationId: '' });
    }
  }, [taxonomyLoaded, filters, onFiltersChange, provinceId, destinationId, validProvince, validArea]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!searchWrapRef.current?.contains(event.target as Node)) {
        setSuggestOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, []);

  const chooseProvince = (rawValue: string) => {
    const value = rawValue === ALL_SENTINEL ? '' : rawValue;
    if (value !== provinceId) {
      onFiltersChange({ ...filters, geographicUnitId: value, destinationId: '' });
    }
  };

  const handleSuggestionPick = (suggestion: LocationSuggestion) => {
    setSuggestOpen(false);
    setActiveIndex(-1);
    if (onSelectSuggestion) {
      onSelectSuggestion(suggestion);
      return;
    }
    if (suggestion.kind === 'province') {
      onFiltersChange({ ...filters, geographicUnitId: suggestion.id, destinationId: '' });
      onQueryChange('');
    } else if (suggestion.kind === 'destination') {
      onFiltersChange({
        ...filters,
        geographicUnitId: suggestion.provinceId || provinceId,
        destinationId: suggestion.id,
      });
      onQueryChange('');
    } else {
      onQueryChange(suggestion.label);
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!suggestOpen || suggestions.length === 0) {
      if (event.key === 'Escape') setSuggestOpen(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(prev => (prev + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(prev => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (event.key === 'Enter' && activeIndex >= 0 && suggestions[activeIndex]) {
      event.preventDefault();
      handleSuggestionPick(suggestions[activeIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setSuggestOpen(false);
      setActiveIndex(-1);
    }
  };

  const activeChips: { key: string; label: string; onRemove: () => void }[] = [];
  if (provinceId) {
    const found = provinces.find(p => getGeoUnitId(p) === provinceId);
    activeChips.push({
      key: 'geographicUnitId',
      label: found ? localizedLocationName(found, locale) : provinceId,
      onRemove: () => {
        if (onRemoveFilterKey) onRemoveFilterKey('geographicUnitId');
        else onFiltersChange({ ...filters, geographicUnitId: '', destinationId: '' });
      },
    });
  }
  if (destinationId) {
    const found = areas.find(a => a.id === destinationId);
    activeChips.push({
      key: 'destinationId',
      label: found?.name ?? destinationId,
      onRemove: () => {
        if (onRemoveFilterKey) onRemoveFilterKey('destinationId');
        else update('destinationId', '');
      },
    });
  }
  if (query.trim()) {
    activeChips.push({
      key: 'q',
      label: `“${query.trim()}”`,
      onRemove: () => {
        if (onClearQuery) onClearQuery();
        else onQueryChange('');
      },
    });
  }
  if (filters.minPrice) {
    activeChips.push({
      key: 'minPrice',
      label: text(`Từ ${Number(filters.minPrice).toLocaleString('vi-VN')}₫`, `From ${Number(filters.minPrice).toLocaleString('en-US')}₫`),
      onRemove: () => (onRemoveFilterKey ? onRemoveFilterKey('minPrice') : update('minPrice', '')),
    });
  }
  if (filters.maxPrice) {
    activeChips.push({
      key: 'maxPrice',
      label: text(`Đến ${Number(filters.maxPrice).toLocaleString('vi-VN')}₫`, `Up to ${Number(filters.maxPrice).toLocaleString('en-US')}₫`),
      onRemove: () => (onRemoveFilterKey ? onRemoveFilterKey('maxPrice') : update('maxPrice', '')),
    });
  }
  if (filters.priceUnit) {
    activeChips.push({
      key: 'priceUnit',
      label: formatPriceUnitSuffix(normalizePriceUnit(filters.priceUnit), locale),
      onRemove: () => (onRemoveFilterKey ? onRemoveFilterKey('priceUnit') : update('priceUnit', '')),
    });
  }
  if (freeOnly) {
    activeChips.push({
      key: 'freeOnly',
      label: text('Miễn phí', 'Free'),
      onRemove: () => (onRemoveFilterKey ? onRemoveFilterKey('freeOnly') : update('freeOnly', '')),
    });
  }
  if (hasPriceFilter && filters.includeUnknownPrice) {
    activeChips.push({
      key: 'includeUnknownPrice',
      label: text('Gồm nơi chưa có giá', 'Includes unknown price'),
      onRemove: () => (onRemoveFilterKey ? onRemoveFilterKey('includeUnknownPrice') : update('includeUnknownPrice', '')),
    });
  }
  if (filters.minRating) {
    activeChips.push({
      key: 'minRating',
      label: text(`${filters.minRating}+ sao`, `${filters.minRating}+ stars`),
      onRemove: () => (onRemoveFilterKey ? onRemoveFilterKey('minRating') : update('minRating', '')),
    });
  }
  if (nearbyFilter) {
    activeChips.push({
      key: 'nearby',
      label: text(`Gần tôi (${nearbyFilter.radiusKm} km)`, `Near me (${nearbyFilter.radiusKm} km)`),
      onRemove: onClearNearby,
    });
  }

  const advancedCount = ['minPrice', 'maxPrice', 'priceUnit', 'freeOnly', 'minRating'].filter(key => filters[key]).length + Number(Boolean(nearbyFilter));
  const canReset = Boolean(query || Object.values(filters).some(Boolean) || nearbyFilter || appliedCount);

  return (
    <form
      className="destination-finder flex flex-col gap-3"
      role="search"
      aria-label={text('Tìm điểm đến', 'Find destinations')}
      onSubmit={event => {
        setSuggestOpen(false);
        setActiveIndex(-1);
        onSubmit(event);
      }}
      onInvalidCapture={event => {
        const details = (event.target as HTMLElement).closest('details');
        if (details) details.open = true;
      }}
    >
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.25fr)_auto] lg:items-end">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="finder-province" className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-heading)]">
            <Icon name="pin" size={14} className="text-[var(--color-link)]" />
            <span>{text('Tỉnh/thành', 'Province')}</span>
          </Label>
          <Select value={provinceId || ALL_SENTINEL} onValueChange={chooseProvince}>
            <SelectTrigger id="finder-province" aria-label={text('Tỉnh thành', 'Province')} className="h-11 w-full">
              <SelectValue placeholder={text('Tất cả tỉnh thành', 'All provinces')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_SENTINEL}>{text('Tất cả tỉnh thành', 'All provinces')}</SelectItem>
              {provinces.map(row => {
                const id = getGeoUnitId(row);
                return (
                  <SelectItem key={id} value={id}>
                    {localizedLocationName(row, locale)}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="finder-area" className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-heading)]">
            <Icon name="map" size={14} className="text-[var(--color-link)]" />
            <span>{text('Khu vực du lịch', 'Travel area')}</span>
          </Label>
          <Select
            value={destinationId || ALL_SENTINEL}
            onValueChange={raw => update('destinationId', raw === ALL_SENTINEL ? '' : raw)}
            disabled={!provinceId || !areas.length}
          >
            <SelectTrigger id="finder-area" aria-label={text('Khu vực du lịch', 'Travel area')} className="h-11 w-full">
              <SelectValue
                placeholder={
                  !provinceId
                    ? text('Chọn tỉnh thành trước', 'Choose a province first')
                    : !areas.length
                      ? text('Chưa có khu vực', 'No areas available')
                      : text('Tất cả khu vực', 'All travel areas')
                }
              />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_SENTINEL}>
                {!provinceId
                  ? text('Chọn tỉnh thành trước', 'Choose a province first')
                  : !areas.length
                    ? text('Chưa có khu vực', 'No areas available')
                    : text('Tất cả khu vực', 'All travel areas')}
              </SelectItem>
              {areas.map(area => (
                <SelectItem key={area.id} value={area.id}>
                  {area.count > 0 ? `${area.name} (${area.count})` : area.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div ref={searchWrapRef} className="relative flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="destination-search" className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-heading)]">
            <Icon name="search" size={14} className="text-[var(--color-link)]" />
            <span>{text('Địa điểm cụ thể', 'Specific place')}</span>
          </Label>
          <Input
            id="destination-search"
            type="search"
            autoComplete="off"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggestOpen && suggestions.length > 0}
            aria-controls="destination-suggestions-list"
            placeholder={text('Tìm tỉnh, khu vực, địa điểm...', 'Search province, area, place...')}
            value={query}
            onFocus={() => {
              if (query.trim()) setSuggestOpen(true);
            }}
            onChange={event => {
              onQueryChange(event.target.value);
              setSuggestOpen(Boolean(event.target.value.trim()));
              setActiveIndex(-1);
            }}
            onKeyDown={handleSearchKeyDown}
            className="h-11 w-full"
          />
          {suggestOpen && suggestions.length > 0 && (
            <div
              id="destination-suggestions-list"
              role="listbox"
              aria-label={text('Gợi ý địa điểm', 'Location suggestions')}
              className="absolute inset-x-0 top-full z-[var(--z-popover)] mt-1 max-h-72 overflow-y-auto rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5 shadow-[var(--shadow-card)]"
            >
              {suggestions.map((item, idx) => (
                <div
                  key={item.key}
                  role="option"
                  aria-selected={idx === activeIndex}
                  tabIndex={-1}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => handleSuggestionPick(item)}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-[8px] px-3 py-2 text-left text-[14px] transition-colors ${
                    idx === activeIndex
                      ? 'bg-[var(--selection-bg)] text-[var(--color-heading)]'
                      : 'text-[var(--color-text)] hover:bg-[var(--color-surface-subtle)]'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-[var(--color-heading)]">{item.label}</span>
                    {item.subtitle && (
                      <span className="block truncate text-[12px] text-[var(--color-text-secondary)]">{item.subtitle}</span>
                    )}
                  </span>
                  <Badge variant="neutral" className="shrink-0">
                    {item.kind === 'province'
                      ? text('Tỉnh/thành', 'Province')
                      : item.kind === 'destination'
                        ? text('Khu vực', 'Area')
                        : text('Địa điểm', 'Place')}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </div>

        <Button
          type="submit"
          variant="primary"
          size="md"
          icon="search"
          disabled={busy}
          className="h-11 w-full whitespace-nowrap lg:w-auto"
        >
          {text('Tìm điểm đến', 'Search places')}
        </Button>
      </div>

      {/* Browser-only "Gần tôi" bar (GPS stays strictly in memory, never in URL/request) */}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Button
          type="button"
          variant={nearbyFilter ? 'secondary' : 'outline'}
          size="sm"
          icon="crosshair"
          disabled={nearbyBusy}
          aria-pressed={Boolean(nearbyFilter)}
          onClick={nearbyFilter ? onClearNearby : onActivateNearby}
        >
          {nearbyBusy ? text('Đang định vị...', 'Locating...') : text('Gần tôi', 'Near me')}
        </Button>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={text('Bán kính gần tôi', 'Nearby radius')}>
          {NEARBY_RADIUS_OPTIONS_KM.map(km => (
            <Button
              key={km}
              type="button"
              variant={nearbyRadiusKm === km ? 'secondary' : 'subtle'}
              size="sm"
              aria-pressed={nearbyRadiusKm === km}
              onClick={() => onNearbyRadiusChange(km)}
              className="tabular-nums"
            >
              {km} km
            </Button>
          ))}
        </div>
        {nearbyFilter && (
          <span className="text-[12px] text-[var(--color-text-secondary)]">
            {text('Vị trí GPS chỉ xử lý tại trình duyệt, không gửi lên máy chủ.', 'GPS stays in your browser and is never sent to the server.')}
          </span>
        )}
        {nearbyError && (
          <span role="status" className="text-[12px] font-medium text-[var(--status-warning-fg)]">
            {nearbyError}
          </span>
        )}
      </div>

      {activeChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label={text('Điều kiện đang lọc', 'Active filters')}>
          {activeChips.map(chip => (
            <span
              key={chip.key}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--selection-bg)] py-0.5 pl-2.5 pr-1 text-[12px] font-medium text-[var(--color-heading)]"
            >
              <span>{chip.label}</span>
              <Button
                type="button"
                variant="subtle"
                size="sm"
                aria-label={text(`Bỏ điều kiện ${chip.label}`, `Remove filter ${chip.label}`)}
                onClick={chip.onRemove}
                className="h-6 w-6 rounded-full p-0"
              >
                ×
              </Button>
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <details className="finder-advanced group w-full sm:w-auto">
          <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-[10px] px-2 py-1 text-[14px] font-semibold text-[var(--color-link)] transition-colors hover:bg-[var(--selection-bg)] [&::-webkit-details-marker]:hidden">
            <Icon name="filter" size={16} />
            <span>{text('Bộ lọc nâng cao', 'More filters')}</span>
            {advancedCount > 0 && (
              <Badge variant="primary" className="tabular-nums">
                {advancedCount}
              </Badge>
            )}
            <Icon name="chevronDown" size={14} className="transition-transform duration-150 group-open:rotate-180" />
          </summary>

          <div className="mt-3 flex flex-col gap-4 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="finder-min-price">{text('Giá tối thiểu (₫)', 'Minimum price (₫)')}</Label>
                <Input
                  id="finder-min-price"
                  type="number"
                  min="0"
                  placeholder={text('Không giới hạn', 'No minimum')}
                  value={filters.minPrice ?? ''}
                  disabled={freeOnly}
                  onChange={event => update('minPrice', event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="finder-max-price">{text('Giá tối đa (₫)', 'Maximum price (₫)')}</Label>
                <Input
                  id="finder-max-price"
                  type="number"
                  min={filters.minPrice || '0'}
                  placeholder={text('Không giới hạn', 'No maximum')}
                  value={filters.maxPrice ?? ''}
                  disabled={freeOnly}
                  onChange={event => update('maxPrice', event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="finder-min-rating">{text('Đánh giá tối thiểu', 'Minimum rating')}</Label>
                <Select
                  value={filters.minRating || ALL_SENTINEL}
                  onValueChange={raw => update('minRating', raw === ALL_SENTINEL ? '' : raw)}
                >
                  <SelectTrigger id="finder-min-rating" aria-label={text('Đánh giá tối thiểu', 'Minimum rating')} className="h-11 w-full">
                    <SelectValue placeholder={text('Tất cả đánh giá', 'Any rating')} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_SENTINEL}>{text('Tất cả đánh giá', 'Any rating')}</SelectItem>
                    {[0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5].map(rating => (
                      <SelectItem key={rating} value={String(rating)}>
                        {rating.toLocaleString(locale === 'vi' ? 'vi-VN' : 'en-US')} {text('sao trở lên', 'stars and up')}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
              <div className="flex w-full flex-col gap-1.5 sm:w-[200px]">
                <Label htmlFor="finder-price-unit">{text('Đơn vị giá', 'Price unit')}</Label>
                <Select
                  value={filters.priceUnit || ALL_SENTINEL}
                  onValueChange={raw => update('priceUnit', raw === ALL_SENTINEL ? '' : raw)}
                  disabled={freeOnly}
                >
                  <SelectTrigger id="finder-price-unit" aria-label={text('Đơn vị giá', 'Price unit')} className="h-11 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_SENTINEL}>{text('Tất cả đơn vị', 'Any unit')}</SelectItem>
                    {ALL_PRICE_UNITS.map(unit => (
                      <SelectItem key={unit} value={unit}>
                        {formatPriceUnitSuffix(unit, locale)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex min-h-11 items-center gap-2">
                <Checkbox
                  id="finder-free-only"
                  checked={freeOnly}
                  onCheckedChange={checked =>
                    onFiltersChange(
                      checked === true
                        ? { ...filters, freeOnly: 'true', minPrice: '', maxPrice: '', priceUnit: '' }
                        : { ...filters, freeOnly: '' },
                    )
                  }
                />
                <Label htmlFor="finder-free-only">{text('Miễn phí', 'Free')}</Label>
              </div>
              <div className="flex min-h-11 items-center gap-2">
                <Checkbox
                  id="finder-include-unknown-price"
                  checked={filters.includeUnknownPrice === 'true'}
                  disabled={!hasPriceFilter}
                  onCheckedChange={checked => update('includeUnknownPrice', checked === true ? 'true' : '')}
                />
                <Label htmlFor="finder-include-unknown-price">
                  {text('Hiện cả nơi chưa có giá', 'Include places without a price')}
                </Label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[13px] text-[var(--color-text-secondary)]">
                {text('Các lựa chọn được áp dụng khi bạn tìm kiếm.', 'Filters are applied when you search.')}
              </span>
              <Button type="submit" variant="secondary" size="sm" icon="arrow" disabled={busy}>
                {text('Áp dụng bộ lọc', 'Apply filters')}
              </Button>
            </div>
          </div>
        </details>

        <div className="ml-auto flex items-center gap-3 text-[13px] text-[var(--color-text-secondary)]" aria-live="polite">
          <span>
            {appliedCount
              ? text(`${appliedCount} điều kiện đang áp dụng`, `${appliedCount} filters active`)
              : text('Khám phá theo cách của bạn', 'Explore your way')}
          </span>
          <Button
            type="button"
            variant="subtle"
            size="sm"
            icon="refresh"
            onClick={onReset}
            disabled={busy || !canReset}
          >
            {text('Đặt lại', 'Reset')}
          </Button>
        </div>
      </div>
    </form>
  );
}
