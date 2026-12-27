// Pure pricing overlap & display helpers shared by Explore, Recommendations, and Detail pages (Plan 02 Phase 3).
// Keep zero React/DOM imports so Node --test can import directly.

export type PriceUnit = 'PER_ITEM' | 'PER_PERSON' | 'PER_TICKET' | 'PER_VISIT' | 'PER_NIGHT';
export type PriceStatus = 'UNKNOWN' | 'FREE' | 'VERIFIED';

export interface PriceRecord {
  price_min?: unknown;
  price_max?: unknown;
  price?: unknown;
  price_unit?: unknown;
  price_status?: unknown;
  currency?: unknown;
}

export interface PriceFilterCriteria {
  minPrice?: number | null;
  maxPrice?: number | null;
  priceUnit?: PriceUnit | null;
  freeOnly?: boolean;
  includeUnknownPrice?: boolean;
  currency?: string;
}

export const ALL_PRICE_UNITS: readonly PriceUnit[] = [
  'PER_ITEM',
  'PER_PERSON',
  'PER_TICKET',
  'PER_VISIT',
  'PER_NIGHT',
];

function toFiniteNumberOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function normalizePriceStatus(record: PriceRecord): PriceStatus | null {
  const raw = typeof record.price_status === 'string' ? record.price_status.trim().toUpperCase() : '';
  if (raw === 'UNKNOWN' || raw === 'FREE' || raw === 'VERIFIED') return raw;
  return null;
}

export function normalizePriceUnit(raw: unknown): PriceUnit | null {
  if (typeof raw !== 'string') return null;
  const up = raw.trim().toUpperCase();
  return (ALL_PRICE_UNITS as readonly string[]).includes(up) ? (up as PriceUnit) : null;
}

export function formatPriceUnitSuffix(unit: PriceUnit | null, locale: 'vi' | 'en'): string {
  switch (unit) {
    case 'PER_ITEM':
      return locale === 'vi' ? 'đ/món' : '/item';
    case 'PER_PERSON':
      return locale === 'vi' ? 'đ/người' : '/person';
    case 'PER_TICKET':
      return locale === 'vi' ? 'đ/vé' : '/ticket';
    case 'PER_VISIT':
      return locale === 'vi' ? 'đ/lượt' : '/visit';
    case 'PER_NIGHT':
      return locale === 'vi' ? 'đ/đêm' : '/night';
    default:
      return locale === 'vi' ? 'đ' : '';
  }
}

export function formatPlacePriceDisplay(
  record: PriceRecord,
  locale: 'vi' | 'en',
  formatCurrency: (amount: number, currency: string) => string,
): string {
  const unknownLabel = locale === 'vi' ? 'Chưa cập nhật giá' : 'Price not updated';
  const freeLabel = locale === 'vi' ? 'Miễn phí' : 'Free';
  const status = normalizePriceStatus(record);
  const currency = typeof record.currency === 'string' && record.currency.trim() ? record.currency.trim().toUpperCase() : 'VND';
  const unit = normalizePriceUnit(record.price_unit);
  const min = toFiniteNumberOrNull(record.price_min ?? record.price);
  const max = toFiniteNumberOrNull(record.price_max);

  // D6 / P3-06: UNKNOWN explicitly means unknown even if legacy numeric price remains.
  if (status === 'UNKNOWN') return unknownLabel;
  if (status === 'FREE') return freeLabel;

  if (min === null && max === null) return unknownLabel;
  if (status === null && min === 0 && (max === null || max === 0)) return freeLabel;

  const fmtAmount = (value: number): string => {
    if (locale === 'vi' && currency === 'VND') {
      return value.toLocaleString('vi-VN');
    }
    return formatCurrency(value, currency);
  };

  const suffix = unit
    ? formatPriceUnitSuffix(unit, locale)
    : locale === 'vi' && currency === 'VND'
      ? 'đ'
      : '';

  if (min !== null && max !== null) {
    if (min === max) return `${fmtAmount(min)}${suffix}`;
    return `${fmtAmount(min)}–${fmtAmount(max)}${suffix}`;
  }
  if (min !== null) {
    return locale === 'vi' ? `Từ ${fmtAmount(min)}${suffix}` : `From ${fmtAmount(min)}${suffix}`;
  }
  return locale === 'vi' ? `Đến ${fmtAmount(max!)}${suffix}` : `Up to ${fmtAmount(max!)}${suffix}`;
}

export function priceEntryMatches(record: PriceRecord, criteria: PriceFilterCriteria): boolean {
  const targetCurrency = (criteria.currency ?? 'VND').toUpperCase();
  const status = normalizePriceStatus(record);
  const currency = typeof record.currency === 'string' && record.currency.trim() ? record.currency.trim().toUpperCase() : 'VND';
  const unit = normalizePriceUnit(record.price_unit);
  const min = toFiniteNumberOrNull(record.price_min ?? record.price);
  const max = toFiniteNumberOrNull(record.price_max);
  const hasMin = criteria.minPrice !== null && criteria.minPrice !== undefined && Number.isFinite(criteria.minPrice);
  const hasMax = criteria.maxPrice !== null && criteria.maxPrice !== undefined && Number.isFinite(criteria.maxPrice);
  const filteringFree = Boolean(criteria.freeOnly);
  const filteringRange = hasMin || hasMax;

  if (!filteringFree && !filteringRange && !criteria.priceUnit) return true;

  // Treat explicit UNKNOWN as missing regardless of leftover price_min/price_max.
  const isKnownLegacy = status === null && (min !== null || max !== null);
  const isVerifiedOrFree = status === 'VERIFIED' || status === 'FREE';
  if (!isVerifiedOrFree && !isKnownLegacy) {
    return Boolean(criteria.includeUnknownPrice);
  }

  if (currency !== targetCurrency) return false;

  if (filteringFree) {
    if (status === 'FREE') return true;
    if (status === null && min === 0 && (max === null || max === 0)) return true;
    return false;
  }

  if (criteria.priceUnit && unit !== criteria.priceUnit) return false;

  if (!filteringRange) return true;

  const eMin = status === 'FREE' ? 0 : min;
  const eMax = status === 'FREE' ? 0 : max;
  if (eMin === null && eMax === null) return false;

  if (hasMax && eMin !== null && eMin > criteria.maxPrice!) return false;
  if (hasMin && eMax !== null && eMax < criteria.minPrice!) return false;
  return true;
}

export function placeMatchesPriceCriteria(
  place: PriceRecord & { offerings?: PriceRecord[] },
  criteria: PriceFilterCriteria,
): boolean {
  const filteringFree = Boolean(criteria.freeOnly);
  const hasMin = criteria.minPrice !== null && criteria.minPrice !== undefined && Number.isFinite(criteria.minPrice);
  const hasMax = criteria.maxPrice !== null && criteria.maxPrice !== undefined && Number.isFinite(criteria.maxPrice);
  if (!filteringFree && !hasMin && !hasMax && !criteria.priceUnit) return true;

  const eligibleOfferings = Array.isArray(place.offerings)
    ? place.offerings.filter(off => {
        const rec = off as Record<string, unknown>;
        const type = String(rec.type ?? rec.item_type ?? '').toUpperCase();
        const st = String(rec.status ?? 'PUBLISHED').toUpperCase();
        return type !== 'EVENT' && st === 'PUBLISHED';
      })
    : [];

  if (eligibleOfferings.length > 0) {
    const anyMatch = eligibleOfferings.some(off => priceEntryMatches(off, { ...criteria, includeUnknownPrice: false }));
    if (anyMatch) return true;
    const anyKnown = eligibleOfferings.some(off => {
      const s = normalizePriceStatus(off);
      if (s === 'VERIFIED' || s === 'FREE') return true;
      return s === null && (toFiniteNumberOrNull(off.price_min ?? off.price) !== null || toFiniteNumberOrNull(off.price_max) !== null);
    });
    if (!anyKnown) {
      return priceEntryMatches(place, criteria);
    }
    return false;
  }

  return priceEntryMatches(place, criteria);
}

export function isNonEventOffering(offering: Record<string, unknown>): boolean {
  const type = String(offering.type ?? offering.item_type ?? '').toUpperCase();
  return type !== 'EVENT';
}
