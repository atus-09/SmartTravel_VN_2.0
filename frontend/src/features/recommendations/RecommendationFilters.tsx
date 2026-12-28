import { useEffect, useMemo, useState } from 'react';
import { useAppPreferences } from '../../app/providers/AppPreferences';
import type { Resource } from '../../shared/api';
import {
  buildAreasForProvince,
  buildGeoUnitMap,
  buildProvinceOptions,
  findProvinceIdForUnit,
  getGeoUnitId,
  localizedLocationName,
  type LocationRecord,
} from '../../shared/location/locationSearch';
import { FilterSheet } from '../../shared/patterns/FilterSheet';
import { type PriceUnit } from '../../shared/pricing/priceOverlap';
import { Badge, Button, FormField, Icon, Input, Label } from '../../shared/ui';
import { Checkbox } from '../../shared/ui/Checkbox';
import { RadioGroup, RadioGroupItem } from '../../shared/ui/RadioGroup';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../shared/ui/Select';
import { Slider } from '../../shared/ui/Slider';
import { searchAddress, type GeocodedPlace } from '../places/geocoding';
import {
  BUDGET_TIER_OPTIONS,
  EXPERIENCE_OPTIONS,
  MIN_RATING_OPTIONS,
  RADIUS_OPTIONS_KM,
  VISIT_TIME_SLOTS,
  localizedName,
  normalizeText,
  type BudgetTier,
  type ExperienceKey,
  type LocationOption,
  type MinRatingOption,
  type RecommendationFilterState,
  type SpaceReliability,
  type SpaceType,
  type VisitTimeSlot,
} from './recommendation-engine';

const SLIDER_MAX_VND = 2_000_000;
const SLIDER_STEP_VND = 50_000;
const ANY_SENTINEL = '__ANY__';

const PRICE_UNIT_CHOICES: ReadonlyArray<{ value: '' | PriceUnit; vi: string; en: string }> = [
  { value: '', vi: 'Tất cả đơn vị', en: 'Any unit' },
  { value: 'PER_ITEM', vi: 'Món (đ/món)', en: 'Per item' },
  { value: 'PER_PERSON', vi: 'Người (đ/người)', en: 'Per person' },
  { value: 'PER_TICKET', vi: 'Vé (đ/vé)', en: 'Per ticket' },
  { value: 'PER_VISIT', vi: 'Lượt (đ/lượt)', en: 'Per visit' },
  { value: 'PER_NIGHT', vi: 'Đêm (đ/đêm)', en: 'Per night' },
];

interface RecommendationFiltersProps {
  filters: RecommendationFilterState;
  categories: Resource[];
  geographicUnits: Resource[];
  destinations: Resource[];
  places: Resource[];
  locationOptions: LocationOption[];
  spaceReliability: SpaceReliability;
  showMap: boolean;
  sort: string;
  nearestBusy?: boolean;
  totalCount: number;
  catalogLoading?: boolean;
  catalogError?: string;
  onToggleMap: () => void;
  onActivateNearest: () => void;
  onChange: (next: RecommendationFilterState) => void;
  onReset: () => void;
  onSearchSubmit?: () => void;
  externalModalOpen?: boolean;
  onExternalModalOpenChange?: (open: boolean) => void;
}

const DISTINCT_EXPERIENCE_LABELS: Record<ExperienceKey, { vi: string; en: string }> = {
  sea_view: { vi: 'Ngắm biển & đảo', en: 'Coastal & sea view' },
  mountain: { vi: 'Núi rừng & cao nguyên', en: 'Highlands & mountains' },
  quiet: { vi: 'Không gian yên tĩnh', en: 'Quiet atmosphere' },
  sunset: { vi: 'Điểm ngắm hoàng hôn', en: 'Sunset viewpoints' },
  street_food: { vi: 'Ẩm thực đường phố', en: 'Street food culture' },
  heritage: { vi: 'Kiến trúc cổ & di tích', en: 'Historic architecture' },
};

export function RecommendationFilters({
  filters,
  categories,
  geographicUnits,
  destinations,
  places,
  locationOptions,
  spaceReliability,
  showMap,
  sort,
  nearestBusy = false,
  totalCount,
  catalogLoading = false,
  catalogError = '',
  onToggleMap,
  onActivateNearest,
  onChange,
  onReset,
  onSearchSubmit,
  externalModalOpen,
  onExternalModalOpenChange,
}: RecommendationFiltersProps) {
  const { locale, text, formatCurrency } = useAppPreferences();
  const [internalModalOpen, setInternalModalOpen] = useState(false);
  const modalOpen = externalModalOpen ?? internalModalOpen;
  const setModalOpen = (next: boolean) => {
    setInternalModalOpen(next);
    onExternalModalOpenChange?.(next);
  };

  // Origin search state inside FilterSheet
  const [originQuery, setOriginQuery] = useState('');
  const [originSuggestions, setOriginSuggestions] = useState<GeocodedPlace[]>([]);
  const [originLoading, setOriginLoading] = useState(false);
  const [geoBusy, setGeoBusy] = useState(false);
  const [geoError, setGeoError] = useState('');

  useEffect(() => {
    if (!modalOpen) return;
    const trimmed = originQuery.trim();
    if (trimmed.length < 3) {
      setOriginSuggestions([]);
      setOriginLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setOriginLoading(true);
      try {
        const results = await searchAddress(trimmed);
        if (!cancelled) setOriginSuggestions(results);
      } catch {
        if (!cancelled) setOriginSuggestions([]);
      } finally {
        if (!cancelled) setOriginLoading(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [originQuery, modalOpen]);

  const geoRecords = geographicUnits as LocationRecord[];
  const destRecords = destinations as LocationRecord[];
  const placeRecords = places as LocationRecord[];

  const unitMap = useMemo(() => buildGeoUnitMap(geoRecords), [geoRecords]);
  const provinceOptions = useMemo(
    () => buildProvinceOptions(geoRecords, locale),
    [geoRecords, locale],
  );

  const selectedProvinceId = useMemo(() => {
    if (filters.geographicUnitId) {
      return findProvinceIdForUnit(filters.geographicUnitId, unitMap) || filters.geographicUnitId;
    }
    return '';
  }, [filters.geographicUnitId, unitMap]);

  const areaOptions = useMemo(
    () =>
      selectedProvinceId
        ? buildAreasForProvince(selectedProvinceId, destRecords, geoRecords, placeRecords, locale)
        : [],
    [selectedProvinceId, destRecords, geoRecords, placeRecords, locale],
  );

  const selectedLocationOption = useMemo(
    () =>
      locationOptions.find(
        opt =>
          (opt.kind === 'destination' && opt.id === filters.destinationId) ||
          (opt.kind === 'geo' && opt.id === (selectedProvinceId || filters.geographicUnitId)),
      ) ?? null,
    [locationOptions, filters.destinationId, filters.geographicUnitId, selectedProvinceId],
  );

  // Deduplicate categories by normalized label so no duplicates appear
  const dedupedCategories = useMemo(() => {
    const seen = new Set<string>();
    const out: Resource[] = [];
    for (const cat of categories) {
      const id = String(cat.category_id ?? cat.id ?? '');
      const label = localizedName(cat, locale);
      if (!id || !label) continue;
      const key = normalizeText(label);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cat);
    }
    return out;
  }, [categories, locale]);

  const experienceItems = useMemo(
    () =>
      EXPERIENCE_OPTIONS.map(exp => {
        const distinct = DISTINCT_EXPERIENCE_LABELS[exp.key];
        return { key: exp.key, label: locale === 'en' ? distinct.en : distinct.vi };
      }),
    [locale],
  );

  // Secondary filters inside FilterSheet
  const sheetFilterCount = useMemo(() => {
    let count = 0;
    if (filters.categoryId) count += 1;
    count += filters.experiences.length;
    if (filters.freeOnly || filters.minPrice || filters.maxPrice || filters.priceUnit) count += 1;
    if (filters.includeUnknownPrice) count += 1;
    if (filters.spaceType && spaceReliability.trusted) count += 1;
    if (filters.minRating) count += 1;
    if (filters.origin) count += 1;
    return count;
  }, [filters, spaceReliability.trusted]);

  const toggleCategory = (id: string) => {
    onChange({
      ...filters,
      categoryId: filters.categoryId === id ? '' : id,
    });
  };

  const toggleExperience = (key: ExperienceKey) => {
    const exists = filters.experiences.includes(key);
    onChange({
      ...filters,
      experiences: exists
        ? filters.experiences.filter(item => item !== key)
        : [...filters.experiences, key],
    });
  };

  const handleProvinceChange = (raw: string) => {
    const nextProv = raw === ANY_SENTINEL ? '' : raw;
    onChange({
      ...filters,
      locationQuery: '',
      geographicUnitId: nextProv,
      destinationId: '',
    });
  };

  const handleAreaChange = (raw: string) => {
    const nextArea = raw === ANY_SENTINEL ? '' : raw;
    onChange({
      ...filters,
      locationQuery: '',
      geographicUnitId: selectedProvinceId,
      destinationId: nextArea,
    });
  };

  const handleBudgetTierChange = (raw: string) => {
    const nextTier = (raw === ANY_SENTINEL ? '' : raw) as BudgetTier;
    if (nextTier === 'FREE') {
      onChange({
        ...filters,
        budgetTier: 'FREE',
        freeOnly: true,
        minPrice: '',
        maxPrice: '',
      });
      return;
    }
    if (nextTier === 'BUDGET') {
      onChange({
        ...filters,
        budgetTier: 'BUDGET',
        freeOnly: false,
        minPrice: '0',
        maxPrice: '100000',
      });
      return;
    }
    if (nextTier === 'MID') {
      onChange({
        ...filters,
        budgetTier: 'MID',
        freeOnly: false,
        minPrice: '100000',
        maxPrice: '500000',
      });
      return;
    }
    if (nextTier === 'HIGH') {
      onChange({
        ...filters,
        budgetTier: 'HIGH',
        freeOnly: false,
        minPrice: '500000',
        maxPrice: '',
      });
      return;
    }
    onChange({
      ...filters,
      budgetTier: '',
      freeOnly: false,
      minPrice: '',
      maxPrice: '',
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearchSubmit?.();
  };

  const handleUseMyLocation = () => {
    setGeoError('');
    if (!navigator.geolocation) {
      setGeoError(text('Trình duyệt không hỗ trợ định vị GPS.', 'Browser does not support geolocation.'));
      return;
    }
    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      pos => {
        setGeoBusy(false);
        onChange({
          ...filters,
          origin: {
            label: text('Vị trí hiện tại của bạn', 'Your current location'),
            // Round GPS to 3 decimals for client-side privacy
            latitude: Math.round(pos.coords.latitude * 1000) / 1000,
            longitude: Math.round(pos.coords.longitude * 1000) / 1000,
            source: 'geolocation',
          },
          radiusKm: filters.radiusKm || '5',
        });
      },
      () => {
        setGeoBusy(false);
        setGeoError(
          text(
            'Không thể lấy vị trí hiện tại. Hãy chọn địa chỉ hoặc tâm thành phố bên dưới.',
            'Unable to access current location. Choose an address or city center below.',
          ),
        );
      },
      { enableHighAccuracy: false, timeout: 8000 },
    );
  };

  const handleUseCityCenter = () => {
    setGeoError('');
    const loc = selectedLocationOption;
    if (loc && typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
      onChange({
        ...filters,
        origin: {
          label: `${text('Tâm', 'Center of')} ${loc.label}`,
          latitude: loc.latitude,
          longitude: loc.longitude,
          source: 'city',
        },
        radiusKm: filters.radiusKm || '5',
      });
      return;
    }
    const fallback = locationOptions.find(opt => typeof opt.latitude === 'number' && typeof opt.longitude === 'number');
    if (fallback && typeof fallback.latitude === 'number' && typeof fallback.longitude === 'number') {
      onChange({
        ...filters,
        origin: {
          label: `${text('Tâm', 'Center of')} ${fallback.label}`,
          latitude: fallback.latitude,
          longitude: fallback.longitude,
          source: 'city',
        },
        radiusKm: filters.radiusKm || '5',
      });
    } else {
      setGeoError(text('Hãy chọn thành phố trước để lấy tâm thành phố.', 'Select a city first to use its center.'));
    }
  };

  const parsedMin = filters.minPrice.trim() ? Number(filters.minPrice) : 0;
  const parsedMax = filters.maxPrice.trim() ? Number(filters.maxPrice) : SLIDER_MAX_VND;
  const sliderMin = Number.isFinite(parsedMin) ? Math.max(0, Math.min(SLIDER_MAX_VND, parsedMin)) : 0;
  const sliderMax = Number.isFinite(parsedMax) ? Math.max(sliderMin, Math.min(SLIDER_MAX_VND, parsedMax)) : SLIDER_MAX_VND;

  const minBudgetNum = filters.minPrice.trim() ? Number(filters.minPrice) : null;
  const maxBudgetNum = filters.maxPrice.trim() ? Number(filters.maxPrice) : null;
  const budgetRangeInvalid =
    minBudgetNum !== null &&
    maxBudgetNum !== null &&
    Number.isFinite(minBudgetNum) &&
    Number.isFinite(maxBudgetNum) &&
    minBudgetNum > maxBudgetNum;

  const minSliderDisplay = sliderMin === 0 ? text('0 ₫', '0 VND') : formatCurrency(sliderMin, 'VND');
  const maxSliderDisplay =
    filters.maxPrice.trim() === '' || sliderMax >= SLIDER_MAX_VND
      ? `${formatCurrency(SLIDER_MAX_VND, 'VND')}+`
      : formatCurrency(sliderMax, 'VND');

  const handleResetAll = () => {
    onReset();
    setOriginQuery('');
    setOriginSuggestions([]);
    setGeoError('');
  };

  const budgetSelectValue = filters.freeOnly
    ? 'FREE'
    : filters.budgetTier || ANY_SENTINEL;

  return (
    <section
      id="rec-discovery-bar"
      aria-label={text('Bộ lọc gợi ý địa điểm', 'Recommendation criteria')}
      className="rounded-[20px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-[var(--shadow-card)] sm:p-5"
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          {/* Province / City */}
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="rec-province-select" className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-heading)]">
              <Icon name="pin" size={14} className="text-[var(--color-link)]" />
              <span>{text('1. Tỉnh / Thành phố', '1. Province / City')}</span>
            </Label>
            <Select
              value={selectedProvinceId || ANY_SENTINEL}
              onValueChange={handleProvinceChange}
              disabled={catalogLoading && provinceOptions.length === 0}
            >
              <SelectTrigger
                id="rec-province-select"
                data-testid="rec-province-select"
                aria-label={text('Tỉnh / Thành phố', 'Province / City')}
                className="h-11 w-full"
              >
                <SelectValue placeholder={text('Tất cả tỉnh/thành', 'All provinces')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY_SENTINEL}>{text('Tất cả tỉnh/thành', 'All provinces')}</SelectItem>
                {provinceOptions.map(prov => {
                  const id = getGeoUnitId(prov);
                  return (
                    <SelectItem key={id} value={id}>
                      {localizedLocationName(prov, locale)}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          {/* Tourism Area (narrowed by selected Province) */}
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="rec-area-select" className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-heading)]">
              <Icon name="compass" size={14} className="text-[var(--color-link)]" />
              <span>{text('Khu vực', 'Area')}</span>
            </Label>
            <Select
              value={filters.destinationId || ANY_SENTINEL}
              onValueChange={handleAreaChange}
              disabled={!selectedProvinceId || areaOptions.length === 0}
            >
              <SelectTrigger
                id="rec-area-select"
                data-testid="rec-area-select"
                aria-label={text('Khu vực', 'Area')}
                className="h-11 w-full"
              >
                <SelectValue
                  placeholder={
                    !selectedProvinceId
                      ? text('Chọn tỉnh/thành trước', 'Select province first')
                      : areaOptions.length === 0
                        ? text('Chưa có khu vực con', 'No sub-areas yet')
                        : text('Tất cả khu vực', 'All areas')
                  }
                />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY_SENTINEL}>{text('Tất cả khu vực', 'All areas')}</SelectItem>
                {areaOptions.map(area => (
                  <SelectItem key={area.id} value={area.id}>
                    {`${area.name} (${area.count})`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Q2: Visit time only */}
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="rec-visit-time-select" className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-heading)]">
              <Icon name="clock" size={14} className="text-[var(--color-link)]" />
              <span>{text('2. Khi nào?', '2. When?')}</span>
            </Label>
            <Select
              value={filters.visitTime || ANY_SENTINEL}
              onValueChange={raw => onChange({ ...filters, visitTime: (raw === ANY_SENTINEL ? '' : raw) as VisitTimeSlot })}
            >
              <SelectTrigger
                id="rec-visit-time-select"
                aria-label={text('Thời điểm ghé thăm', 'Visit time')}
                className="h-11 w-full"
              >
                <SelectValue placeholder={text('Khung giờ', 'Time')} />
              </SelectTrigger>
              <SelectContent>
                {VISIT_TIME_SLOTS.map(slot => (
                  <SelectItem key={slot.value || 'any'} value={slot.value || ANY_SENTINEL}>
                    {slot.value === ''
                      ? text('Mọi khung giờ', 'Any time')
                      : locale === 'en' ? slot.en : slot.vi}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Q3: Budget preset */}
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="rec-budget-select" className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-heading)]">
              <Icon name="price" size={14} className="text-[var(--color-link)]" />
              <span>{text('3. Ngân sách?', '3. Budget?')}</span>
            </Label>
            <Select value={budgetSelectValue} onValueChange={handleBudgetTierChange}>
              <SelectTrigger id="rec-budget-select" aria-label={text('Ngân sách', 'Budget')} className="h-11 w-full">
                <SelectValue placeholder={text('Tất cả mức giá', 'Any budget')} />
              </SelectTrigger>
              <SelectContent>
                {BUDGET_TIER_OPTIONS.map(tier => (
                  <SelectItem key={tier.value || 'any'} value={tier.value || ANY_SENTINEL}>
                    {locale === 'en' ? tier.en : tier.vi}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Action controls: Search, Nearest to me, FilterSheet trigger, Map toggle */}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" size="md" icon="search" className="h-11 whitespace-nowrap">
            {text('Tìm gợi ý', 'Search')}
          </Button>
          <Button
            type="button"
            variant={sort === 'nearest' ? 'secondary' : 'outline'}
            size="md"
            icon="crosshair"
            data-testid="rec-nearest-btn"
            aria-pressed={sort === 'nearest'}
            disabled={nearestBusy}
            onClick={onActivateNearest}
            className="h-11 whitespace-nowrap"
          >
            {nearestBusy ? text('Đang định vị...', 'Locating...') : text('Gần tôi nhất', 'Nearest to me')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="md"
            icon="filter"
            aria-expanded={modalOpen}
            onClick={() => setModalOpen(true)}
            className="h-11 whitespace-nowrap"
          >
            <span>{text('Bộ lọc', 'Filters')}</span>
            {sheetFilterCount > 0 && (
              <Badge variant="primary" className="tabular-nums">
                {sheetFilterCount}
              </Badge>
            )}
          </Button>
          <Button
            type="button"
            variant={showMap ? 'secondary' : 'outline'}
            size="md"
            icon="map"
            aria-pressed={showMap}
            onClick={onToggleMap}
            className="h-11 whitespace-nowrap"
          >
            {showMap ? text('Ẩn bản đồ', 'Hide map') : text('Bản đồ', 'Map')}
          </Button>
          {catalogError && (
            <span className="text-[13px] text-[var(--status-error-fg)]">{catalogError}</span>
          )}
        </div>
      </form>

      {/* Secondary Filters inside FilterSheet */}
      <FilterSheet
        open={modalOpen}
        onOpenChange={setModalOpen}
        title={text('Bộ lọc chi tiết', 'Detailed filters')}
        description={text(
          'Tinh chỉnh loại hình, trải nghiệm, ngân sách theo đơn vị và bán kính tìm kiếm.',
          'Refine place types, experiences, unit-based budget range, and search radius.',
        )}
        appliedCount={sheetFilterCount}
        resultCount={totalCount}
        onReset={handleResetAll}
        applyDisabled={budgetRangeInvalid}
      >
        <div className="flex flex-col gap-6">
          {/* Categories */}
          {dedupedCategories.length > 0 && (
            <section className="flex flex-col gap-2.5">
              <h3 className="m-0 text-[15px] font-bold text-[var(--color-heading)]">
                {text('Loại hình địa điểm', 'Place types')}
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label={text('Loại hình địa điểm', 'Place types')}>
                {dedupedCategories.map(cat => {
                  const id = String(cat.category_id ?? cat.id ?? '');
                  const label = localizedName(cat, locale);
                  const checked = filters.categoryId === id;
                  return (
                    <label
                      key={id}
                      className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)]"
                    >
                      <Checkbox checked={checked} onCheckedChange={() => toggleCategory(id)} />
                      <span>{label}</span>
                    </label>
                  );
                })}
              </div>
            </section>
          )}

          {/* Experiences (deduplicated distinct wording) */}
          <section className="flex flex-col gap-2.5 border-t border-[var(--color-border)] pt-5">
            <h3 className="m-0 text-[15px] font-bold text-[var(--color-heading)]">
              {text('Bầu không khí & trải nghiệm', 'Experiences & vibe')}
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label={text('Trải nghiệm ưu tiên', 'Preferred experiences')}>
              {experienceItems.map(exp => {
                const checked = filters.experiences.includes(exp.key);
                return (
                  <label
                    key={exp.key}
                    className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)]"
                  >
                    <Checkbox checked={checked} onCheckedChange={() => toggleExperience(exp.key)} />
                    <span>{exp.label}</span>
                  </label>
                );
              })}
            </div>
          </section>

          {/* Budget range + 5 units + Free independent of unit + Include unknown */}
          <section className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-5">
            <h3 className="m-0 text-[15px] font-bold text-[var(--color-heading)]">
              {text('Ngân sách chi tiết', 'Detailed budget')}
            </h3>

            <label className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)]">
              <Checkbox
                data-testid="rec-free-only-checkbox"
                checked={filters.freeOnly}
                onCheckedChange={checked => {
                  const isFree = checked === true;
                  onChange({
                    ...filters,
                    freeOnly: isFree,
                    budgetTier: isFree ? 'FREE' : filters.budgetTier === 'FREE' ? '' : filters.budgetTier,
                    minPrice: isFree ? '' : filters.minPrice,
                    maxPrice: isFree ? '' : filters.maxPrice,
                  });
                }}
              />
              <span>{text('Miễn phí (áp dụng mọi đơn vị giá)', 'Free (matches any price unit)')}</span>
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-semibold text-[var(--color-heading)]">
                {text('Đơn vị tính giá', 'Price unit')}
              </span>
              <RadioGroup
                data-testid="rec-price-unit-group"
                value={filters.priceUnit || ANY_SENTINEL}
                onValueChange={v =>
                  onChange({
                    ...filters,
                    priceUnit: (v === ANY_SENTINEL ? '' : v) as '' | PriceUnit,
                  })
                }
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                aria-label={text('Đơn vị tính giá', 'Price unit')}
              >
                {PRICE_UNIT_CHOICES.map(choice => {
                  const radioVal = choice.value || ANY_SENTINEL;
                  return (
                    <label
                      key={radioVal}
                      className="flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-[var(--color-border)] px-3 py-2 text-[14px]"
                    >
                      <RadioGroupItem value={radioVal} />
                      <span>{text(choice.vi, choice.en)}</span>
                    </label>
                  );
                })}
              </RadioGroup>
            </div>

            <div className="flex items-center justify-between text-[13px] font-semibold tabular-nums text-[var(--color-heading)]">
              <span>{minSliderDisplay}</span>
              <span>{maxSliderDisplay}</span>
            </div>
            <Slider
              min={0}
              max={SLIDER_MAX_VND}
              step={SLIDER_STEP_VND}
              value={[sliderMin, sliderMax]}
              thumbLabels={[text('Ngân sách tối thiểu', 'Minimum budget'), text('Ngân sách tối đa', 'Maximum budget')]}
              onValueChange={([nextMin, nextMax]) => {
                onChange({
                  ...filters,
                  budgetTier: '',
                  freeOnly: false,
                  minPrice: nextMin <= 0 ? '' : String(nextMin),
                  maxPrice: nextMax >= SLIDER_MAX_VND ? '' : String(nextMax),
                });
              }}
            />
            <div className="grid grid-cols-2 gap-3">
              <FormField id="sheet-min-price" label={text('Tối thiểu (VND)', 'Min (VND)')}>
                <Input
                  id="sheet-min-price"
                  type="number"
                  min={0}
                  step={10000}
                  placeholder="0"
                  value={filters.minPrice}
                  onChange={e =>
                    onChange({
                      ...filters,
                      budgetTier: '',
                      freeOnly: false,
                      minPrice: e.target.value,
                    })
                  }
                />
              </FormField>
              <FormField id="sheet-max-price" label={text('Tối đa (VND)', 'Max (VND)')}>
                <Input
                  id="sheet-max-price"
                  type="number"
                  min={0}
                  step={10000}
                  placeholder="500000"
                  value={filters.maxPrice}
                  onChange={e =>
                    onChange({
                      ...filters,
                      budgetTier: '',
                      freeOnly: false,
                      maxPrice: e.target.value,
                    })
                  }
                />
              </FormField>
            </div>
            {budgetRangeInvalid && (
              <p className="m-0 text-[13px] font-medium text-[var(--status-error-fg)]">
                {text('Mức tối thiểu đang lớn hơn mức tối đa.', 'Minimum budget cannot exceed maximum budget.')}
              </p>
            )}

            <label className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)]">
              <Checkbox
                data-testid="rec-include-unknown-price"
                checked={filters.includeUnknownPrice}
                onCheckedChange={checked =>
                  onChange({ ...filters, includeUnknownPrice: checked === true })
                }
              />
              <span>{text('Hiện cả nơi chưa có giá', 'Include places without price')}</span>
            </label>

            <p className="m-0 text-[12px] leading-[18px] text-[var(--color-text-secondary)]">
              {text(
                'Mặc định khi đặt giới hạn ngân sách, địa điểm chưa có thông tin giá sẽ bị loại (không coi là miễn phí).',
                'By default, when a budget limit is set, places with unknown prices are excluded rather than treated as free.',
              )}
            </p>
          </section>

          {/* Indoor / Outdoor (only when reliable) */}
          {spaceReliability.trusted && (
            <section className="flex flex-col gap-2.5 border-t border-[var(--color-border)] pt-5">
              <h3 className="m-0 text-[15px] font-bold text-[var(--color-heading)]">
                {text('Không gian', 'Space')}
              </h3>
              <RadioGroup
                value={filters.spaceType || ANY_SENTINEL}
                onValueChange={raw => onChange({ ...filters, spaceType: (raw === ANY_SENTINEL ? '' : raw) as SpaceType })}
                className="flex flex-wrap gap-4"
              >
                <label className="flex cursor-pointer items-center gap-2 text-[14px]">
                  <RadioGroupItem value={ANY_SENTINEL} />
                  <span>{text('Tất cả', 'Any')}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-[14px]">
                  <RadioGroupItem value="INDOOR" />
                  <span>{text('Trong nhà', 'Indoor')}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-[14px]">
                  <RadioGroupItem value="OUTDOOR" />
                  <span>{text('Ngoài trời', 'Outdoor')}</span>
                </label>
              </RadioGroup>
            </section>
          )}

          {/* Minimum rating */}
          <section className="flex flex-col gap-2.5 border-t border-[var(--color-border)] pt-5">
            <h3 className="m-0 text-[15px] font-bold text-[var(--color-heading)]">
              {text('Đánh giá tối thiểu', 'Minimum rating')}
            </h3>
            <RadioGroup
              value={filters.minRating || ANY_SENTINEL}
              onValueChange={raw => onChange({ ...filters, minRating: (raw === ANY_SENTINEL ? '' : raw) as MinRatingOption })}
              className="grid grid-cols-2 gap-2"
            >
              {MIN_RATING_OPTIONS.map(opt => (
                <label
                  key={opt.value || 'any'}
                  className="flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-[var(--color-border)] px-3 py-2 text-[14px]"
                >
                  <RadioGroupItem value={opt.value || ANY_SENTINEL} />
                  <span>{locale === 'en' ? opt.en : opt.vi}</span>
                </label>
              ))}
            </RadioGroup>
          </section>

          {/* Distance from origin */}
          <section className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-5">
            <h3 className="m-0 text-[15px] font-bold text-[var(--color-heading)]">
              {text('Khoảng cách từ điểm xuất phát', 'Distance from origin')}
            </h3>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" icon="crosshair" disabled={geoBusy} onClick={handleUseMyLocation}>
                {geoBusy ? text('Đang định vị...', 'Locating...') : text('Vị trí của tôi', 'My location')}
              </Button>
              <Button type="button" variant="outline" size="sm" icon="compass" onClick={handleUseCityCenter}>
                {text('Tâm thành phố', 'City center')}
              </Button>
            </div>
            <div className="flex flex-col gap-1.5">
              <Input
                type="text"
                placeholder={text('Nhập địa chỉ xuất phát (vd: Bến Thành, Hồ Hoàn Kiếm...)', 'Enter starting address...')}
                value={originQuery}
                onChange={e => setOriginQuery(e.target.value)}
                aria-label={text('Địa chỉ xuất phát', 'Origin address')}
              />
              {originLoading && (
                <span className="text-[12px] text-[var(--color-text-secondary)]">{text('Đang tìm...', 'Searching...')}</span>
              )}
            </div>
            {originSuggestions.length > 0 && (
              <div className="flex flex-col gap-1.5">
                {originSuggestions.map(item => (
                  <Button
                    key={item.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    icon="pin"
                    className="h-auto justify-start py-2 text-left"
                    onClick={() => {
                      onChange({
                        ...filters,
                        origin: {
                          label: item.address || item.name,
                          latitude: item.latitude,
                          longitude: item.longitude,
                          source: 'geocoder',
                        },
                        radiusKm: filters.radiusKm || '5',
                      });
                      setOriginQuery(item.address || item.name);
                      setOriginSuggestions([]);
                    }}
                  >
                    <span className="truncate">{item.address || item.name}</span>
                  </Button>
                ))}
              </div>
            )}
            {geoError && <p className="m-0 text-[13px] text-[var(--status-error-fg)]">{geoError}</p>}
            {filters.origin && (
              <div className="flex flex-col gap-2 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
                <div className="flex items-center justify-between gap-2 text-[13px]">
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--color-heading)]">
                    <Icon name="pin" size={14} className="shrink-0" />
                    <span className="truncate">{filters.origin.label}</span>
                  </span>
                  <Button
                    type="button"
                    variant="subtle"
                    size="sm"
                    onClick={() => onChange({ ...filters, origin: null, radiusKm: '' })}
                  >
                    {text('Bỏ mốc', 'Clear')}
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={text('Bán kính tìm kiếm', 'Search radius')}>
                  {RADIUS_OPTIONS_KM.map(km => {
                    const active = (filters.radiusKm || '5') === km;
                    return (
                      <Button
                        key={km}
                        type="button"
                        variant={active ? 'secondary' : 'outline'}
                        size="sm"
                        aria-pressed={active}
                        onClick={() => onChange({ ...filters, radiusKm: km })}
                      >
                        {km} km
                      </Button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>
      </FilterSheet>
    </section>
  );
}
