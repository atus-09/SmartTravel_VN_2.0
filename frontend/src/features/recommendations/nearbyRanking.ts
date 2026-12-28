import {
  getGroupSpec,
  resolveNearbyGroup,
  type CategoryGroupSpec,
  type NearbyGroupKey,
} from './categoryGroups';

export const NEARBY_RADIUS_TIERS_KM = [5, 10, 20, 50] as const;
export const NEARBY_GROUP_PREVIEW_LIMIT = 6;
export const BAYESIAN_M = 10;
export const BAYESIAN_MU = 3.5;

export interface NearbyCityPreset {
  key: string;
  labelVi: string;
  labelEn: string;
  aliases?: readonly string[];
  latitude: number;
  longitude: number;
}

export const NEARBY_CITY_PRESETS: readonly NearbyCityPreset[] = [
  { key: 'ha-noi', labelVi: 'Hà Nội', labelEn: 'Hanoi', latitude: 21.0285, longitude: 105.8542 },
  { key: 'ho-chi-minh', labelVi: 'TP. Hồ Chí Minh', labelEn: 'Ho Chi Minh City', latitude: 10.7769, longitude: 106.7009 },
  { key: 'da-nang', labelVi: 'Đà Nẵng', labelEn: 'Da Nang', latitude: 16.0544, longitude: 108.2022 },
  { key: 'ninh-binh', labelVi: 'Ninh Bình', labelEn: 'Ninh Binh', latitude: 20.2506, longitude: 105.9745 },
  { key: 'hue', labelVi: 'Huế', labelEn: 'Hue', aliases: ['Thừa Thiên Huế'], latitude: 16.4637, longitude: 107.5909 },
  { key: 'hoi-an', labelVi: 'Hội An', labelEn: 'Hoi An', aliases: ['Quảng Nam'], latitude: 15.8801, longitude: 108.338 },
  { key: 'da-lat', labelVi: 'Đà Lạt', labelEn: 'Da Lat', latitude: 11.9404, longitude: 108.4583 },
];

export interface RankingOriginLike {
  latitude: number;
  longitude: number;
  source: 'geolocation' | 'geocoder' | 'city';
}

/**
 * Privacy guard: NEVER send browser geolocation coordinates (or max_distance_km derived from them)
 * to any server endpoint. City presets and geocoder picks remain eligible for server ranking.
 */
export function sanitizeRankingOriginForServer(
  origin: RankingOriginLike | null | undefined,
): { latitude: number; longitude: number } | undefined {
  if (!origin || origin.source === 'geolocation') return undefined;
  if (!Number.isFinite(origin.latitude) || !Number.isFinite(origin.longitude)) return undefined;
  return { latitude: origin.latitude, longitude: origin.longitude };
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function bayesianRating(
  rating: number | null,
  reviewCount: number,
  m = BAYESIAN_M,
  mu = BAYESIAN_MU,
): number | null {
  if (rating === null || !Number.isFinite(rating) || !Number.isFinite(reviewCount) || reviewCount <= 0) {
    return null;
  }
  return (reviewCount * rating + m * mu) / (reviewCount + m);
}

export function parseNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function parsePriceUnit(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export interface ScoredNearbyPlace<T extends Record<string, unknown> = Record<string, unknown>> {
  place: T;
  placeId: string;
  groupKey: NearbyGroupKey;
  score: number;
  distanceKm: number;
  minPrice: number | null;
  maxPrice: number | null;
  priceUnit: string | null;
  hasValidPricedUnit: boolean;
  isBudgetFriendly: boolean;
  rating: number | null;
  reviewCount: number;
  bayesianScore: number | null;
  rank: number;
}

export interface NearbyGroupResult<T extends Record<string, unknown> = Record<string, unknown>> {
  groupKey: NearbyGroupKey;
  spec: CategoryGroupSpec;
  radiusKmUsed: number;
  totalCount: number;
  items: ScoredNearbyPlace<T>[];
}

export function scoreNearbyCandidate(params: {
  distanceKm: number;
  radiusKmUsed: number;
  price: number | null;
  priceUnit: string | null;
  rating: number | null;
  reviewCount: number;
  spec: CategoryGroupSpec;
}): {
  excluded: boolean;
  score: number;
  hasValidPricedUnit: boolean;
  isBudgetFriendly: boolean;
  bayesianScore: number | null;
} {
  const { distanceKm, radiusKmUsed, price, priceUnit, rating, reviewCount, spec } = params;

  const hasValidPricedUnit = price !== null && priceUnit !== null && priceUnit === spec.expectedPriceUnit;

  // Exclude ONLY when price is known AND matches the group's expected unit AND exceeds the cap.
  if (hasValidPricedUnit && price > spec.maxBudgetVnd) {
    return {
      excluded: true,
      score: 0,
      hasValidPricedUnit,
      isBudgetFriendly: false,
      bayesianScore: null,
    };
  }

  let weightedSum = 0;
  let weightTotal = 0;

  // 50% distance
  const distNorm = radiusKmUsed > 0 ? clamp01(1 - distanceKm / radiusKmUsed) : 0;
  weightedSum += 0.5 * distNorm;
  weightTotal += 0.5;

  // 25% price (only when price is known AND matches group expectedPriceUnit)
  if (hasValidPricedUnit) {
    const priceNorm = spec.maxBudgetVnd > 0 ? clamp01(1 - price / spec.maxBudgetVnd) : price <= 0 ? 1 : 0;
    weightedSum += 0.25 * priceNorm;
    weightTotal += 0.25;
  }

  // 25% Bayesian rating (only when reviewCount > 0)
  const bayes = bayesianRating(rating, reviewCount);
  if (bayes !== null) {
    const ratingNorm = clamp01(bayes / 5);
    weightedSum += 0.25 * ratingNorm;
    weightTotal += 0.25;
  }

  return {
    excluded: false,
    score: weightTotal > 0 ? weightedSum / weightTotal : 0,
    hasValidPricedUnit,
    isBudgetFriendly: hasValidPricedUnit && price <= spec.maxBudgetVnd,
    bayesianScore: bayes,
  };
}

function validCoordPair(lat: unknown, lon: unknown): [number, number] | null {
  const nLat = parseNullableNumber(lat);
  const nLon = parseNullableNumber(lon);
  if (nLat === null || nLon === null) return null;
  if (Math.abs(nLat) > 90 || Math.abs(nLon) > 180) return null;
  return [nLat, nLon];
}

export function rankNearbyGroup<T extends Record<string, unknown>>(params: {
  groupKey: NearbyGroupKey;
  places: readonly T[];
  categories: readonly Record<string, unknown>[];
  origin: { latitude: number; longitude: number };
  minItems?: number;
  radiusTiersKm?: readonly number[];
}): NearbyGroupResult<T> {
  const {
    groupKey,
    places,
    categories,
    origin,
    minItems = NEARBY_GROUP_PREVIEW_LIMIT,
    radiusTiersKm = NEARBY_RADIUS_TIERS_KM,
  } = params;
  const spec = getGroupSpec(groupKey);
  const categoriesById = new Map(
    categories.map(cat => [String(cat.category_id ?? cat.id ?? ''), cat]),
  );

  interface EligibleEntry {
    place: T;
    placeId: string;
    distanceKm: number;
    minPrice: number | null;
    maxPrice: number | null;
    effectivePrice: number | null;
    priceUnit: string | null;
    rating: number | null;
    reviewCount: number;
  }

  const eligible: EligibleEntry[] = [];
  const maxTier = radiusTiersKm[radiusTiersKm.length - 1] ?? 50;

  for (const place of places) {
    if (resolveNearbyGroup(place, categoriesById) !== groupKey) continue;
    const coords = validCoordPair(place.latitude, place.longitude);
    if (!coords) continue;
    const placeId = String(place.place_id ?? place.id ?? '').trim();
    if (!placeId) continue;

    const minPrice = parseNullableNumber(place.price_min ?? place.price);
    const maxPrice = parseNullableNumber(place.price_max);
    const effectivePrice = minPrice ?? maxPrice;
    const priceUnit = parsePriceUnit(place.price_unit);

    // Budget cap exclusion strictly when price is known AND matches group expected unit.
    if (effectivePrice !== null && priceUnit !== null && priceUnit === spec.expectedPriceUnit && effectivePrice > spec.maxBudgetVnd) {
      continue;
    }

    const distanceKm = haversineDistanceKm(origin.latitude, origin.longitude, coords[0], coords[1]);
    if (distanceKm > maxTier) continue;

    const rating = parseNullableNumber(place.rating_avg ?? place.rating ?? place.average_rating);
    const rawCount = parseNullableNumber(place.review_count ?? place.rating_count) ?? 0;
    const reviewCount = rawCount > 0 ? rawCount : 0;

    eligible.push({
      place,
      placeId,
      distanceKm,
      minPrice,
      maxPrice,
      effectivePrice,
      priceUnit,
      rating,
      reviewCount,
    });
  }

  let radiusKmUsed = maxTier;
  let withinRadius: EligibleEntry[] = [];
  for (const tier of radiusTiersKm) {
    const subset = eligible.filter(entry => entry.distanceKm <= tier);
    withinRadius = subset;
    radiusKmUsed = tier;
    if (subset.length >= minItems) break;
  }

  const scored: Array<Omit<ScoredNearbyPlace<T>, 'rank'>> = [];
  for (const entry of withinRadius) {
    const result = scoreNearbyCandidate({
      distanceKm: entry.distanceKm,
      radiusKmUsed,
      price: entry.effectivePrice,
      priceUnit: entry.priceUnit,
      rating: entry.rating,
      reviewCount: entry.reviewCount,
      spec,
    });
    if (result.excluded) continue;
    scored.push({
      place: entry.place,
      placeId: entry.placeId,
      groupKey,
      score: result.score,
      distanceKm: entry.distanceKm,
      minPrice: entry.minPrice,
      maxPrice: entry.maxPrice,
      priceUnit: entry.priceUnit,
      hasValidPricedUnit: result.hasValidPricedUnit,
      isBudgetFriendly: result.isBudgetFriendly,
      rating: entry.rating,
      reviewCount: entry.reviewCount,
      bayesianScore: result.bayesianScore,
    });
  }

  scored.sort((a, b) => {
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > 1e-9) return scoreDiff;
    if (a.hasValidPricedUnit !== b.hasValidPricedUnit) return a.hasValidPricedUnit ? -1 : 1;
    const distDiff = a.distanceKm - b.distanceKm;
    if (Math.abs(distDiff) > 1e-9) return distDiff;
    return a.placeId.localeCompare(b.placeId);
  });

  const ranked = scored.map((item, idx) => ({ ...item, rank: idx + 1 }));
  return {
    groupKey,
    spec,
    radiusKmUsed,
    totalCount: ranked.length,
    items: ranked,
  };
}

export function rankAllNearbyGroups<T extends Record<string, unknown>>(params: {
  places: readonly T[];
  categories: readonly Record<string, unknown>[];
  origin: { latitude: number; longitude: number };
  minItems?: number;
  radiusTiersKm?: readonly number[];
}): Record<NearbyGroupKey, NearbyGroupResult<T>> {
  return {
    PLAY: rankNearbyGroup({ ...params, groupKey: 'PLAY' }),
    FOOD: rankNearbyGroup({ ...params, groupKey: 'FOOD' }),
    STAY: rankNearbyGroup({ ...params, groupKey: 'STAY' }),
  };
}
