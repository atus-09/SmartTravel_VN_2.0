export interface LocationRecord {
  id?: string | number;
  geographic_unit_id?: string | number;
  destination_id?: string | number;
  place_id?: string | number;
  parent_id?: string | number | null;
  level?: string;
  code?: string;
  status?: string;
  name?: string;
  name_vi?: string;
  name_en?: string;
  address?: string;
  aliases?: unknown;
  geographic_unit_ids?: unknown;
  destination_ids?: unknown;
  latitude?: number | string | null;
  longitude?: number | string | null;
  [key: string]: unknown;
}

export type AppLocale = 'vi' | 'en';

export interface AreaOption {
  id: string;
  name: string;
  count: number;
  destination: LocationRecord;
}

export interface LocationSuggestion {
  key: string;
  id: string;
  kind: 'province' | 'destination' | 'place';
  label: string;
  subtitle: string;
  rank: number;
  provinceId?: string;
  record: LocationRecord;
}

export const NON_SENSITIVE_EXPLORE_FILTER_KEYS = [
  'q',
  'categoryId',
  'geographicUnitId',
  'destinationId',
  'minPrice',
  'maxPrice',
  'priceUnit',
  'freeOnly',
  'includeUnknownPrice',
  'minRating',
] as const;

// Mirrors PriceUnit; listed here because node --test loads this file without a bundler to resolve imports.
const EXPLORE_PRICE_UNITS: readonly string[] = ['PER_ITEM', 'PER_PERSON', 'PER_TICKET', 'PER_VISIT', 'PER_NIGHT'];
const EXPLORE_URL_FILTER_KEYS = NON_SENSITIVE_EXPLORE_FILTER_KEYS.filter(key => key !== 'q' && key !== 'categoryId');

export const NEARBY_RADIUS_OPTIONS_KM = [1, 3, 5, 10, 25] as const;

const TEST_NAME_RE = /^(Integration\b|P0\d[\s_-]|synthetic\b|[0-9a-f]{8}-[0-9a-f]{4}-)/i;

export function normalizeLocationText(value: unknown): string {
  return String(value ?? '')
    .replaceAll('đ', 'd')
    .replaceAll('Đ', 'd')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export function isTestLocationRecord(row: LocationRecord): boolean {
  const name = String(row.name_vi ?? row.name ?? '');
  return TEST_NAME_RE.test(name);
}

export function getGeoUnitId(row: LocationRecord): string {
  return String(row.geographic_unit_id ?? row.id ?? '');
}

export function getDestinationId(row: LocationRecord): string {
  return String(row.destination_id ?? row.id ?? '');
}

export function getPlaceId(row: LocationRecord): string {
  return String(row.place_id ?? row.id ?? '');
}

export function localizedLocationName(row: LocationRecord, locale: AppLocale): string {
  const val = locale === 'en'
    ? row.name_en ?? row.name_vi ?? row.name
    : row.name_vi ?? row.name ?? row.name_en;
  return typeof val === 'string' && val.trim() ? val.trim() : '';
}

export function getAliases(row: LocationRecord): string[] {
  if (!Array.isArray(row.aliases)) return [];
  return row.aliases
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
}

export function buildGeoUnitMap(geographicUnits: LocationRecord[]): Map<string, LocationRecord> {
  const map = new Map<string, LocationRecord>();
  for (const unit of geographicUnits) {
    const id = getGeoUnitId(unit);
    if (id) map.set(id, unit);
  }
  return map;
}

export function belongsToGeographicUnit(
  unitId: string,
  ancestorId: string,
  unitMap: Map<string, LocationRecord>,
): boolean {
  if (!unitId || !ancestorId) return false;
  if (unitId === ancestorId) return true;
  const seen = new Set<string>();
  let current = unitId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const unit = unitMap.get(current);
    const parentId = unit?.parent_id ? String(unit.parent_id) : '';
    if (!parentId) return false;
    if (parentId === ancestorId) return true;
    current = parentId;
  }
  return false;
}

export function isStrictlyUnderProvince(
  unitId: string,
  provinceId: string,
  unitMap: Map<string, LocationRecord>,
): boolean {
  if (!unitId || !provinceId || unitId === provinceId) return false;
  return belongsToGeographicUnit(unitId, provinceId, unitMap);
}

export function isProvinceWideDestination(
  destination: LocationRecord,
  unitMap: Map<string, LocationRecord>,
  provinceId?: string,
): boolean {
  const scopes = Array.isArray(destination.geographic_unit_ids)
    ? destination.geographic_unit_ids.map(String)
    : [];
  if (scopes.length === 0) return false;
  if (provinceId && scopes.includes(provinceId)) return true;
  return scopes.some(id => unitMap.get(id)?.level === 'PROVINCE');
}

export function findProvinceIdForUnit(
  unitId: string,
  unitMap: Map<string, LocationRecord>,
): string {
  const seen = new Set<string>();
  let current = unitId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const unit = unitMap.get(current);
    if (!unit) return '';
    if (unit.level === 'PROVINCE') return current;
    current = unit.parent_id ? String(unit.parent_id) : '';
  }
  return '';
}

export function isActiveDestination(dest: LocationRecord): boolean {
  return !['INACTIVE', 'ARCHIVED', 'HIDDEN'].includes(String(dest.status ?? '').toUpperCase());
}

export function isActiveGeoUnit(unit: LocationRecord): boolean {
  return String(unit.status ?? 'ACTIVE').toUpperCase() !== 'RETIRED';
}

export function buildProvinceOptions(
  geographicUnits: LocationRecord[],
  locale: AppLocale,
): LocationRecord[] {
  return geographicUnits
    .filter(u => u.level === 'PROVINCE' && isActiveGeoUnit(u) && !isTestLocationRecord(u))
    .sort((a, b) => localizedLocationName(a, locale).localeCompare(localizedLocationName(b, locale), locale));
}

export function buildAreasForProvince(
  provinceId: string,
  destinations: LocationRecord[],
  geographicUnits: LocationRecord[],
  places: LocationRecord[],
  locale: AppLocale,
  selectedAreaId = '',
): AreaOption[] {
  if (!provinceId) return [];
  const unitMap = buildGeoUnitMap(geographicUnits);
  const placeIdsByDest = new Map<string, Set<string>>();

  for (const place of places) {
    if (isTestLocationRecord(place)) continue;
    const pid = getPlaceId(place);
    if (!pid || !Array.isArray(place.destination_ids)) continue;
    for (const rawDestId of place.destination_ids) {
      const did = String(rawDestId);
      let set = placeIdsByDest.get(did);
      if (!set) {
        set = new Set<string>();
        placeIdsByDest.set(did, set);
      }
      set.add(pid);
    }
  }

  const options = destinations
    .filter(dest => {
      if (!isActiveDestination(dest) || isTestLocationRecord(dest)) return false;
      const scopes = Array.isArray(dest.geographic_unit_ids)
        ? dest.geographic_unit_ids.map(String)
        : [];
      if (scopes.length === 0) return false;
      if (isProvinceWideDestination(dest, unitMap, provinceId)) return false;
      return scopes.every(id => isStrictlyUnderProvince(id, provinceId, unitMap));
    })
    .map(dest => {
      const id = getDestinationId(dest);
      return {
        id,
        name: localizedLocationName(dest, locale),
        count: placeIdsByDest.get(id)?.size ?? 0,
        destination: dest,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, locale));

  const hasPopulatedArea = options.some(item => item.count > 0);
  // Hide empty areas (e.g. Thủ Đức/Dĩ An before batch 5A) when sibling areas already have places.
  // The selected area always stays listed, otherwise an applied filter would silently lose its label.
  return hasPopulatedArea ? options.filter(item => item.count > 0 || item.id === selectedAreaId) : options;
}

function matchRank(queryNorm: string, candidates: string[]): number {
  let best = 99;
  for (const raw of candidates) {
    const norm = normalizeLocationText(raw);
    if (!norm) continue;
    if (norm === queryNorm) return 0;
    if (norm.startsWith(queryNorm)) best = Math.min(best, 1);
    else if (norm.includes(queryNorm)) best = Math.min(best, 2);
  }
  return best;
}

const KIND_ORDER: Record<LocationSuggestion['kind'], number> = {
  province: 0,
  destination: 1,
  place: 2,
};

export function searchLocationSuggestions(
  query: string,
  input: {
    geographicUnits: LocationRecord[];
    destinations: LocationRecord[];
    places: LocationRecord[];
    locale: AppLocale;
    provinceId?: string;
    destinationId?: string;
    limit?: number;
  },
): LocationSuggestion[] {
  const qNorm = normalizeLocationText(query);
  if (!qNorm) return [];
  const limit = input.limit ?? 8;
  const unitMap = buildGeoUnitMap(input.geographicUnits);
  const provinces = buildProvinceOptions(input.geographicUnits, input.locale);
  const provinceNamesNorm = new Set<string>();
  for (const prov of provinces) {
    provinceNamesNorm.add(normalizeLocationText(localizedLocationName(prov, 'vi')));
    provinceNamesNorm.add(normalizeLocationText(localizedLocationName(prov, 'en')));
    for (const a of getAliases(prov)) provinceNamesNorm.add(normalizeLocationText(a));
  }

  const destMatches: LocationSuggestion[] = [];
  const seenDestAliasOrName = new Set<string>();

  for (const dest of input.destinations) {
    if (!isActiveDestination(dest) || isTestLocationRecord(dest)) continue;
    // Skip province-wide destinations when their province exists (no hardcoded names).
    if (isProvinceWideDestination(dest, unitMap)) continue;
    const scopes = Array.isArray(dest.geographic_unit_ids)
      ? dest.geographic_unit_ids.map(String)
      : [];
    const destProvinceId = scopes.length > 0 ? findProvinceIdForUnit(scopes[0], unitMap) : '';
    if (input.provinceId && destProvinceId && destProvinceId !== input.provinceId) continue;

    const label = localizedLocationName(dest, input.locale);
    const aliases = getAliases(dest);
    const nameCandidates = [
      String(dest.name_vi ?? dest.name ?? ''),
      String(dest.name_en ?? ''),
      ...aliases,
    ];
    const rank = matchRank(qNorm, nameCandidates);
    if (rank >= 99) continue;
    for (const n of nameCandidates) {
      const k = normalizeLocationText(n);
      if (k) seenDestAliasOrName.add(k);
    }
    const provUnit = destProvinceId ? unitMap.get(destProvinceId) : undefined;
    destMatches.push({
      key: `destination:${getDestinationId(dest)}`,
      id: getDestinationId(dest),
      kind: 'destination',
      label,
      subtitle: provUnit ? localizedLocationName(provUnit, input.locale) : (input.locale === 'en' ? 'Travel area' : 'Khu vực du lịch'),
      rank,
      provinceId: destProvinceId || undefined,
      record: dest,
    });
  }

  const suggestions: LocationSuggestion[] = [];

  for (const prov of provinces) {
    const provId = getGeoUnitId(prov);
    if (input.provinceId && provId !== input.provinceId) continue;
    const label = localizedLocationName(prov, input.locale);
    const nameCandidates = [
      String(prov.name_vi ?? prov.name ?? ''),
      String(prov.name_en ?? ''),
      ...getAliases(prov),
    ];
    const rank = matchRank(qNorm, nameCandidates);
    if (rank < 99) {
      suggestions.push({
        key: `province:${provId}`,
        id: provId,
        kind: 'province',
        label,
        subtitle: input.locale === 'en' ? 'Province / City' : 'Tỉnh / Thành phố',
        rank,
        provinceId: provId,
        record: prov,
      });
    }
  }

  // Deduplicate destinations by id
  const seenDestIds = new Set<string>();
  for (const d of destMatches) {
    if (seenDestIds.has(d.id)) continue;
    seenDestIds.add(d.id);
    suggestions.push(d);
  }

  // Places matching query (within selected province / destination if provided)
  const scopedPlaces = input.places.filter(p => !isTestLocationRecord(p));
  const placeNameCounts = new Map<string, number>();
  for (const p of scopedPlaces) {
    const key = normalizeLocationText(localizedLocationName(p, input.locale));
    if (key) placeNameCounts.set(key, (placeNameCounts.get(key) ?? 0) + 1);
  }

  const seenPlaceIds = new Set<string>();
  for (const place of scopedPlaces) {
    const pid = getPlaceId(place);
    if (!pid || seenPlaceIds.has(pid)) continue;
    const placeGeoId = place.geographic_unit_id ? String(place.geographic_unit_id) : '';
    const placeDestIds = Array.isArray(place.destination_ids) ? place.destination_ids.map(String) : [];
    if (input.provinceId && !belongsToGeographicUnit(placeGeoId, input.provinceId, unitMap)) continue;
    if (input.destinationId && !placeDestIds.includes(input.destinationId)) continue;

    const label = localizedLocationName(place, input.locale);
    const rank = matchRank(qNorm, [
      String(place.name_vi ?? place.name ?? ''),
      String(place.name_en ?? ''),
    ]);
    if (rank >= 99) continue;
    seenPlaceIds.add(pid);

    const dupCount = placeNameCounts.get(normalizeLocationText(label)) ?? 0;
    const provId = findProvinceIdForUnit(placeGeoId, unitMap);
    const provName = provId ? localizedLocationName(unitMap.get(provId)!, input.locale) : '';
    const shortAddress = typeof place.address === 'string' && place.address.trim()
      ? place.address.trim().slice(0, 64)
      : '';
    const subtitle = dupCount > 1 && shortAddress
      ? shortAddress
      : provName || shortAddress || (input.locale === 'en' ? 'Place' : 'Địa điểm');

    suggestions.push({
      key: `place:${pid}`,
      id: pid,
      kind: 'place',
      label,
      subtitle,
      rank,
      provinceId: provId || undefined,
      record: place,
    });
  }

  // Silence unused warning for provinceNamesNorm / seenDestAliasOrName (used for parity checks)
  void provinceNamesNorm;
  void seenDestAliasOrName;

  suggestions.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (KIND_ORDER[a.kind] !== KIND_ORDER[b.kind]) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    return a.label.localeCompare(b.label, input.locale);
  });

  return suggestions.slice(0, limit);
}

export function filterPlacesByLocation(
  places: LocationRecord[],
  criteria: { geographicUnitId?: string; destinationId?: string },
  geographicUnits: LocationRecord[],
): LocationRecord[] {
  const unitMap = buildGeoUnitMap(geographicUnits);
  return places.filter(place => {
    if (criteria.geographicUnitId) {
      const geoId = place.geographic_unit_id ? String(place.geographic_unit_id) : '';
      if (!belongsToGeographicUnit(geoId, criteria.geographicUnitId, unitMap)) return false;
    }
    if (criteria.destinationId) {
      const destIds = Array.isArray(place.destination_ids) ? place.destination_ids.map(String) : [];
      if (!destIds.includes(criteria.destinationId)) return false;
    }
    return true;
  });
}

export function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function sanitizeExploreFiltersForRequest(filters: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of NON_SENSITIVE_EXPLORE_FILTER_KEYS) {
    const val = filters[key];
    if (typeof val === 'string' && val.trim() !== '') {
      out[key] = val.trim();
    }
  }
  // Hand-edited URLs must not reach the API with values its contract rejects.
  if (out.priceUnit && !EXPLORE_PRICE_UNITS.includes(out.priceUnit)) delete out.priceUnit;
  for (const key of ['freeOnly', 'includeUnknownPrice']) {
    if (out[key] && out[key] !== 'true') delete out[key];
  }
  if (!hasExplorePriceFilter(out)) delete out.includeUnknownPrice;
  return out;
}

export function hasExplorePriceFilter(filters: Record<string, string>): boolean {
  return Boolean(filters.minPrice || filters.maxPrice || filters.priceUnit || filters.freeOnly === 'true');
}

/** Catalog keeps the legacy "contained in range" match unless OVERLAP is requested explicitly. */
export function buildExploreApiFilters(filters: Record<string, string>): Record<string, string> {
  const clean = sanitizeExploreFiltersForRequest(filters);
  return hasExplorePriceFilter(clean) ? { ...clean, priceMatch: 'OVERLAP' } : clean;
}

export function readExploreFiltersFromSearch(search: string): {
  query: string;
  categoryId: string;
  filters: Record<string, string>;
} {
  const params = new URLSearchParams(search);
  const query = params.get('q')?.trim() ?? '';
  const categoryId = params.get('categoryId')?.trim() ?? '';
  const filters: Record<string, string> = {};
  for (const key of EXPLORE_URL_FILTER_KEYS) {
    const val = params.get(key)?.trim();
    if (val) filters[key] = val;
  }
  return { query, categoryId, filters: sanitizeExploreFiltersForRequest(filters) };
}

export function buildExploreSearchParams(input: {
  query?: string;
  categoryId?: string;
  filters?: Record<string, string>;
}): URLSearchParams {
  const params = new URLSearchParams();
  if (input.query?.trim()) params.set('q', input.query.trim());
  if (input.categoryId?.trim()) params.set('categoryId', input.categoryId.trim());
  const clean = sanitizeExploreFiltersForRequest(input.filters ?? {});
  for (const key of EXPLORE_URL_FILTER_KEYS) {
    if (clean[key]) params.set(key, clean[key]);
  }
  return params;
}
