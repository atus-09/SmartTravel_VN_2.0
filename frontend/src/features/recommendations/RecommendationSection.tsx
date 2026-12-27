import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppPreferences } from '../../app/providers/AppPreferences';
import { useAuth } from '../../app/providers/AuthProvider';
import { type Resource, type TravelClient } from '../../shared/api';
import { Badge, Button, Card, EmptyState, ErrorState, Icon, Skeleton } from '../../shared/ui';
import { Pagination } from '../../shared/ui/Pagination';
import { useProgressiveRanking } from './useProgressiveRanking';
import { InteractiveMap, validCoordinates, type MapPoint } from '../places/InteractiveMap';
import { PlaceDetailPage } from '../places/PlaceDetailPage';
import { hydratePlaceWithOpenData, hydratePlacesWithOpenData, loadOpenDataPlaces } from '../places/osmCatalog';
import { cachedFirstPlacesPage, cachedTaxonomy, dedupePlacesById, fetchAllRemainingPlaces } from '../places/catalogCache';
import { AddToTripModal } from './AddToTripModal';
import { NEARBY_GROUP_SPECS, type NearbyGroupKey } from './categoryGroups';
import { NearbyOriginBar, resolveDefaultNearbyOrigin } from './NearbyOriginBar';
import {
  NEARBY_GROUP_PREVIEW_LIMIT,
  rankAllNearbyGroups,
  sanitizeRankingOriginForServer,
  type ScoredNearbyPlace,
} from './nearbyRanking';
import { RecommendationCard } from './RecommendationCard';
import { RecommendationFilters } from './RecommendationFilters';
import {
  sendImpressions,
  sendRankingFeedback,
  type RankingRequestPayload,
} from './ranking-api';
import {
  buildGeoUnitMap,
  findProvinceIdForUnit,
  getDestinationId,
  type LocationRecord,
} from '../../shared/location/locationSearch';
import {
  ALL_PRICE_UNITS,
  formatPriceUnitSuffix,
  type PriceUnit,
} from '../../shared/pricing/priceOverlap';
import {
  BUDGET_TIER_OPTIONS,
  EXPERIENCE_OPTIONS,
  INITIAL_FILTERS,
  VISIT_TIME_SLOTS,
  rankAndFilterPlaces,
  assessSpaceReliability,
  buildLocationOptions,
  isTestFixture,
  localizedName,
  type ExperienceKey,
  type OriginLocation,
  type RankedRecommendation,
  type RecommendationFilterState,
} from './recommendation-engine';

export interface RecommendationSectionProps {
  travel: TravelClient;
  onNavigate: (section: string) => void;
  busy?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_EXPERIENCES = new Set<string>(['sea_view', 'mountain', 'quiet', 'sunset', 'street_food', 'heritage']);
const VALID_BUDGET_TIERS = new Set<string>(['FREE', 'BUDGET', 'MID', 'HIGH']);
const VALID_VISIT_TIMES = new Set<string>(['MORNING', 'NOON', 'AFTERNOON', 'EVENING']);
const VALID_RATINGS = new Set<string>(['3', '3.5', '4', '4.5']);
const VALID_PRICE_UNITS = new Set<string>(ALL_PRICE_UNITS);
const PAGE_SIZE = 12;

function readInitialFiltersFromUrl(): RecommendationFilterState {
  try {
    const params = new URLSearchParams(window.location.search);
    const dest = params.get('destination_id') ?? '';
    const geo = params.get('geographic_unit_id') ?? '';
    const cat = params.get('category_id') ?? '';
    const exps = (params.get('pref') ?? '')
      .split(',')
      .map(s => s.trim())
      .filter(s => VALID_EXPERIENCES.has(s)) as ExperienceKey[];
    const tier = params.get('budget_tier') ?? '';
    const minP = params.get('min_budget') ?? '';
    const maxP = params.get('max_budget') ?? '';
    const pUnit = (params.get('price_unit') ?? '').trim().toUpperCase();
    const freeOnly = params.get('free_only') === 'true' || params.get('free_only') === '1' || tier === 'FREE';
    const includeUnknownPrice =
      params.get('include_unknown_price') === 'true' || params.get('include_unknown_price') === '1';
    const vTime = params.get('visit_time') ?? '';
    const minR = params.get('min_rating') ?? '';
    // Legacy ?companion=... URL parameter is intentionally ignored for backwards compatibility (P4-02).
    return {
      ...INITIAL_FILTERS,
      destinationId: UUID_RE.test(dest) ? dest : '',
      geographicUnitId: UUID_RE.test(geo) ? geo : '',
      categoryId: UUID_RE.test(cat) ? cat : '',
      experiences: exps,
      budgetTier: VALID_BUDGET_TIERS.has(tier) ? (tier as RecommendationFilterState['budgetTier']) : '',
      minPrice: /^\d+$/.test(minP) ? minP : '',
      maxPrice: /^\d+$/.test(maxP) ? maxP : '',
      priceUnit: VALID_PRICE_UNITS.has(pUnit) ? (pUnit as PriceUnit) : '',
      freeOnly,
      includeUnknownPrice,
      visitTime: VALID_VISIT_TIMES.has(vTime) ? (vTime as RecommendationFilterState['visitTime']) : '',
      minRating: VALID_RATINGS.has(minR) ? (minR as RecommendationFilterState['minRating']) : '',
    };
  } catch {
    return INITIAL_FILTERS;
  }
}

function syncNonSensitiveFiltersToUrl(filters: RecommendationFilterState) {
  try {
    const url = new URL(window.location.href);
    if (url.pathname !== '/goi-y') return;
    const params = new URLSearchParams();
    if (filters.destinationId && UUID_RE.test(filters.destinationId)) params.set('destination_id', filters.destinationId);
    if (filters.geographicUnitId && UUID_RE.test(filters.geographicUnitId)) params.set('geographic_unit_id', filters.geographicUnitId);
    if (filters.categoryId && UUID_RE.test(filters.categoryId)) params.set('category_id', filters.categoryId);
    if (filters.experiences.length > 0) params.set('pref', filters.experiences.join(','));
    if (filters.budgetTier) params.set('budget_tier', filters.budgetTier);
    if (filters.minPrice && /^\d+$/.test(filters.minPrice)) params.set('min_budget', filters.minPrice);
    if (filters.maxPrice && /^\d+$/.test(filters.maxPrice)) params.set('max_budget', filters.maxPrice);
    if (filters.priceUnit) params.set('price_unit', filters.priceUnit);
    if (filters.freeOnly) params.set('free_only', 'true');
    if (filters.includeUnknownPrice) params.set('include_unknown_price', 'true');
    if (filters.visitTime) params.set('visit_time', filters.visitTime);
    if (filters.minRating) params.set('min_rating', filters.minRating);
    const nextSearch = params.toString();
    const nextUrl = nextSearch ? `${url.pathname}?${nextSearch}` : url.pathname;
    if (window.location.pathname + window.location.search !== nextUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
  } catch {
    // Ignore history API restrictions
  }
}

export function RecommendationSection({ travel, onNavigate, busy: externalBusy = false }: RecommendationSectionProps) {
  const { locale, text, formatCurrency } = useAppPreferences();
  const { isAuthenticated, user } = useAuth();

  const [catalogPlaces, setCatalogPlaces] = useState<Resource[]>([]);
  const [categories, setCategories] = useState<Resource[]>([]);
  const [tags, setTags] = useState<Resource[]>([]);
  const [geographicUnits, setGeographicUnits] = useState<Resource[]>([]);
  const [destinations, setDestinations] = useState<Resource[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');

  const [sort, setSort] = useState('recommended');
  const [collecting, setCollecting] = useState(false);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [feedbackSent, setFeedbackSent] = useState<Record<string, 'ACCEPT' | 'SKIP'>>({});

  const [filters, setFilters] = useState<RecommendationFilterState>(() => readInitialFiltersFromUrl());
  const [nearbyOrigin, setNearbyOrigin] = useState<OriginLocation>(() => resolveDefaultNearbyOrigin(locale));
  const [nearestOrigin, setNearestOrigin] = useState<OriginLocation | null>(null);
  const [nearestBusy, setNearestBusy] = useState(false);
  const [nearestGeoNotice, setNearestGeoNotice] = useState('');
  const [taxonomyLoaded, setTaxonomyLoaded] = useState(false);
  const [expandedNearbyGroup, setExpandedNearbyGroup] = useState<NearbyGroupKey | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [highlightedPlaceId, setHighlightedPlaceId] = useState<string>('');
  const [selectedPlace, setSelectedPlace] = useState<Resource | null>(null);
  const [tripTargetPlace, setTripTargetPlace] = useState<Resource | null>(null);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);

  const metadataSeqRef = useRef(0);
  const openDataRef = useRef<Resource[]>([]);
  const sessionIdRef = useRef<string>(crypto.randomUUID());
  const sentImpressionsRef = useRef<Set<string>>(new Set());
  const cardNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const dwellTimersRef = useRef<Map<string, number>>(new Map());
  const savedScrollYRef = useRef(0);

  const isBusy = busy || externalBusy;

  useEffect(() => {
    setCurrentPage(1);
  }, [filters]);

  const loadMetadata = useCallback(async () => {
    const seq = ++metadataSeqRef.current;
    setCatalogError('');
    setCatalogLoading(true);
    try {
      void cachedTaxonomy(travel, 'tags').then(rows => {
        if (seq === metadataSeqRef.current) setTags(rows.filter(t => !isTestFixture(t)));
      }).catch(() => {});
      const data = loadOpenDataPlaces().catch(() => [] as Resource[]);
      void data.then(rows => { if (seq === metadataSeqRef.current) openDataRef.current = rows; });

      const taxonomy = Promise.all([
        cachedTaxonomy(travel, 'categories').catch(() => [] as Resource[]),
        cachedTaxonomy(travel, 'geographic-units').catch(() => [] as Resource[]),
        cachedTaxonomy(travel, 'destinations').catch(() => [] as Resource[]),
      ]).then(([categories, units, destinations]) => {
        if (seq !== metadataSeqRef.current) return;
        setCategories(categories.filter(c => !isTestFixture(c)));
        setGeographicUnits(units.filter(g => !isTestFixture(g)));
        setDestinations(destinations.filter(d => !isTestFixture(d)));
        setTaxonomyLoaded(true);
      });
      const firstPage = await cachedFirstPlacesPage(travel, 12);
      if (seq !== metadataSeqRef.current) return;
      const firstItems = (firstPage.items ?? []).filter(p => !isTestFixture(p));
      setCatalogPlaces(firstItems);
      setCatalogLoading(false);
      setCollecting(Boolean(firstPage.next_cursor));
      const rows = firstPage.next_cursor ? await fetchAllRemainingPlaces(travel, firstPage) : firstItems;
      if (seq !== metadataSeqRef.current) return;
      const clean = dedupePlacesById(rows).filter(p => !isTestFixture(p));
      setCatalogPlaces(clean);
      setCollecting(false);
      const [openData] = await Promise.all([data, taxonomy]);
      if (seq === metadataSeqRef.current && openData.length) {
        setCatalogPlaces(hydratePlacesWithOpenData(clean, openData));
      }
    } catch {
      if (seq === metadataSeqRef.current) {
        setCollecting(false);
        setCatalogError(text('Chưa tải được đầy đủ địa điểm. Vui lòng thử lại.', 'Could not load all places. Please try again.'));
        setCatalogLoading(false);
      }
    }
  }, [travel, text]);

  const loadFavorites = useCallback(async () => {
    if (!isAuthenticated) {
      setFavoriteIds(new Set());
      return;
    }
    try {
      const data = await travel.readAll('community', '/me/favorites');
      setFavoriteIds(new Set((data.items ?? []).map(item => String(item.place_id ?? item.id ?? ''))));
    } catch {
      // Keep favorites empty if community service unavailable
    }
  }, [travel, isAuthenticated]);

  useEffect(() => {
    void loadMetadata();
    return () => { metadataSeqRef.current++; };
  }, [loadMetadata]);

  useEffect(() => {
    void loadFavorites();
  }, [loadFavorites]);

  const expandGeoUnitIds = useCallback((selectedGeoId: string): string[] => {
    if (!selectedGeoId) return [];
    const result = new Set<string>([selectedGeoId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const u of geographicUnits) {
        const id = String(u.geographic_unit_id ?? u.id ?? '');
        const parentId = u.parent_id ? String(u.parent_id) : '';
        if (id && parentId && result.has(parentId) && !result.has(id)) {
          result.add(id);
          changed = true;
        }
      }
    }
    return [...result];
  }, [geographicUnits]);

  const locationOptions = useMemo(
    () => buildLocationOptions(geographicUnits, destinations, catalogPlaces, locale),
    [geographicUnits, destinations, catalogPlaces, locale],
  );

  useEffect(() => {
    if (filters.locationQuery || (!filters.destinationId && !filters.geographicUnitId) || locationOptions.length === 0) {
      return;
    }
    const found = locationOptions.find(
      opt =>
        (opt.kind === 'destination' && opt.id === filters.destinationId) ||
        (opt.kind === 'geo' && opt.id === filters.geographicUnitId),
    );
    if (found) {
      setFilters(prev => (prev.locationQuery ? prev : { ...prev, locationQuery: found.label }));
    }
  }, [filters.destinationId, filters.geographicUnitId, filters.locationQuery, locationOptions]);

  const unitMap = useMemo(
    () => buildGeoUnitMap(geographicUnits as LocationRecord[]),
    [geographicUnits],
  );

  // Sync parent province when a shared URL supplies only destination_id; never drop URL IDs before taxonomy loads (P2-08).
  useEffect(() => {
    if (!taxonomyLoaded || !filters.destinationId || filters.geographicUnitId) return;
    const dest = destinations.find(d => getDestinationId(d as LocationRecord) === filters.destinationId);
    const scopeIds = Array.isArray(dest?.geographic_unit_ids) ? dest.geographic_unit_ids.map(String) : [];
    const inferredProvince = scopeIds.map(id => findProvinceIdForUnit(id, unitMap)).find(Boolean) ?? '';
    if (inferredProvince) {
      setFilters(prev => (prev.geographicUnitId ? prev : { ...prev, geographicUnitId: inferredProvince }));
    }
  }, [taxonomyLoaded, filters.destinationId, filters.geographicUnitId, destinations, unitMap]);

  const selectedLocationLabel = useMemo(() => {
    const parts: string[] = [];
    if (filters.destinationId) {
      const dest = destinations.find(d => getDestinationId(d as LocationRecord) === filters.destinationId);
      if (dest) parts.push(localizedName(dest, locale));
    }
    if (filters.geographicUnitId) {
      const unit = unitMap.get(filters.geographicUnitId);
      if (unit) parts.push(localizedName(unit as Resource, locale));
    }
    if (parts.length > 0) return parts.join(', ');
    const match = locationOptions.find(
      opt =>
        (opt.kind === 'geo' && opt.id === filters.geographicUnitId) ||
        (opt.kind === 'destination' && opt.id === filters.destinationId),
    );
    return match?.label || filters.locationQuery.trim();
  }, [destinations, unitMap, locale, locationOptions, filters.geographicUnitId, filters.destinationId, filters.locationQuery]);

  const spaceReliability = useMemo(
    () => assessSpaceReliability(catalogPlaces, tags),
    [catalogPlaces, tags],
  );

  const buildRankingPayload = useCallback(
    (activeFilters: RecommendationFilterState): RankingRequestPayload => {
      const payload: RankingRequestPayload = {
        topN: 50,
        currency: 'VND',
        timezone: 'Asia/Ho_Chi_Minh',
        session_id: sessionIdRef.current,
      };
      if (activeFilters.destinationId && UUID_RE.test(activeFilters.destinationId)) {
        payload.destination_id = activeFilters.destinationId;
      }
      if (activeFilters.geographicUnitId && UUID_RE.test(activeFilters.geographicUnitId)) {
        payload.geographic_unit_id = activeFilters.geographicUnitId;
        payload.expanded_geo_unit_ids = expandGeoUnitIds(activeFilters.geographicUnitId).slice(0, 256);
      }
      if (activeFilters.categoryId && UUID_RE.test(activeFilters.categoryId)) {
        payload.category_ids = [activeFilters.categoryId];
      }
      const soft: Record<string, number> = {};
      for (const exp of activeFilters.experiences) {
        soft[exp] = 1.0;
      }
      if (Object.keys(soft).length > 0) {
        payload.soft_preferences = soft;
      }
      const requestedFree = Boolean(activeFilters.freeOnly || activeFilters.budgetTier === 'FREE');
      if (requestedFree) {
        payload.free_only = true;
      } else {
        const tierSpec = BUDGET_TIER_OPTIONS.find(t => t.value === activeFilters.budgetTier);
        const parsedMin = activeFilters.minPrice.trim() !== '' ? Number(activeFilters.minPrice) : tierSpec?.min;
        const parsedMax = activeFilters.maxPrice.trim() !== '' ? Number(activeFilters.maxPrice) : tierSpec?.max;
        if (parsedMin !== undefined && Number.isFinite(parsedMin) && parsedMin >= 0) payload.min_budget = parsedMin;
        if (parsedMax !== undefined && Number.isFinite(parsedMax) && parsedMax >= 0) payload.max_budget = parsedMax;
      }
      if (activeFilters.priceUnit) {
        payload.price_unit = activeFilters.priceUnit;
      }
      if (activeFilters.includeUnknownPrice) {
        payload.include_unknown_price = true;
      }
      if (activeFilters.minRating) {
        const mr = Number(activeFilters.minRating);
        if (Number.isFinite(mr) && mr >= 1 && mr <= 5) payload.min_rating = mr;
      }
      if (spaceReliability.trusted && (activeFilters.spaceType === 'INDOOR' || activeFilters.spaceType === 'OUTDOOR')) {
        payload.space_type = activeFilters.spaceType;
      }
      const safeOrigin = sanitizeRankingOriginForServer(activeFilters.origin);
      if (safeOrigin) {
        payload.origin = safeOrigin;
        if (activeFilters.radiusKm) {
          const km = Number(activeFilters.radiusKm);
          if (Number.isFinite(km) && km > 0) payload.max_distance_km = km;
        }
      }
      if (activeFilters.visitTime) {
        payload.visit_time = activeFilters.visitTime;
        payload.exclude_closed = true;
      }
      return payload;
    },
    [expandGeoUnitIds, spaceReliability.trusted],
  );

  const isFilteredMode = Boolean(
    filters.locationQuery.trim() ||
    filters.geographicUnitId ||
    filters.destinationId ||
    filters.categoryId ||
    filters.experiences.length > 0 ||
    filters.budgetTier ||
    filters.minPrice.trim() ||
    filters.maxPrice.trim() ||
    filters.priceUnit ||
    filters.freeOnly ||
    filters.includeUnknownPrice ||
    filters.visitTime ||
    (filters.spaceType && spaceReliability.trusted) ||
    filters.minRating ||
    filters.origin ||
    filters.radiusKm,
  );
  const isNearbyDefaultMode = !isFilteredMode && sort !== 'nearest';

  const handleActivateNearest = useCallback(() => {
    setSort('nearest');
    setCurrentPage(1);
    setNearestGeoNotice('');
    if (!navigator.geolocation) {
      setNearestGeoNotice(
        text(
          'Trình duyệt không hỗ trợ định vị. Hãy chọn địa chỉ hoặc tâm khu vực trong Bộ lọc.',
          'Geolocation is not supported. Choose an address or area center in Filters.',
        ),
      );
      return;
    }
    setNearestBusy(true);
    navigator.geolocation.getCurrentPosition(
      pos => {
        setNearestBusy(false);
        setNearestOrigin({
          label: text('Vị trí của bạn', 'Your location'),
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          source: 'geolocation',
        });
      },
      () => {
        setNearestBusy(false);
        setNearestGeoNotice(
          text(
            'Không thể truy cập vị trí GPS. Hãy chọn địa chỉ hoặc tâm khu vực trong Bộ lọc.',
            'Could not access GPS location. Choose an address or area center in Filters.',
          ),
        );
      },
      { enableHighAccuracy: false, timeout: 8000 },
    );
  }, [text]);

  useEffect(() => syncNonSensitiveFiltersToUrl(filters), [filters]);
  const validBudget =
    filters.freeOnly ||
    !filters.minPrice ||
    !filters.maxPrice ||
    Number(filters.minPrice) <= Number(filters.maxPrice);
  const ranking = useProgressiveRanking(
    travel,
    buildRankingPayload(filters),
    JSON.stringify([user?.user_id, filters.destinationId || filters.geographicUnitId || filters.locationQuery]),
    validBudget && sort === 'recommended' && !isNearbyDefaultMode,
    !catalogLoading,
  );
  const rankingResponse = ranking.response;
  const [lockedOrder, setLockedOrder] = useState<Map<string, number>>();
  useEffect(() => {
    setLockedOrder(undefined);
    setFeedbackSent({});
  }, [filters, sort, rankingResponse, user?.user_id]);
  const aiItems = useMemo(
    () => (sort === 'recommended' ? new Map(rankingResponse?.results.map(item => [item.place_id, item])) : new Map()),
    [rankingResponse, sort],
  );

  const categoriesById = useMemo(
    () => new Map(categories.map(c => [String(c.category_id ?? c.id ?? ''), c])),
    [categories],
  );

  const toNearbyRecommendation = useCallback(
    (scored: ScoredNearbyPlace<Resource>): RankedRecommendation => {
      const place = scored.place;
      const catIds: string[] = Array.isArray(place.category_ids)
        ? place.category_ids.map(String)
        : place.category_id
          ? [String(place.category_id)]
          : [];
      const primaryCat = catIds.map(id => categoriesById.get(id)).find(Boolean);
      const categoryLabel = primaryCat
        ? localizedName(primaryCat, locale)
        : typeof place.category_name === 'string'
          ? place.category_name
          : text('Điểm đến', 'Destination');
      return {
        place,
        placeId: scored.placeId,
        rank: scored.rank,
        score: scored.score,
        name: localizedName(place, locale, text('Điểm đến chưa có tên', 'Unnamed destination')),
        address: typeof place.address === 'string' ? place.address : '',
        summary: typeof place.description === 'string' ? place.description.trim() : '',
        categoryLabel,
        rating: scored.rating,
        reviewCount: scored.reviewCount,
        minPrice: scored.minPrice,
        maxPrice: scored.maxPrice,
        priceUnit: scored.priceUnit,
        isBudgetFriendly: scored.isBudgetFriendly,
        currency: typeof place.currency === 'string' ? place.currency : 'VND',
        distanceKm: scored.distanceKm,
        spaceLabel: '',
        reasons: [],
      };
    },
    [categoriesById, locale, text],
  );

  const nearbyGroups = useMemo(
    () =>
      rankAllNearbyGroups({
        places: catalogPlaces.filter(p => !isTestFixture(p)),
        categories,
        origin: nearbyOrigin,
      }),
    [catalogPlaces, categories, nearbyOrigin],
  );

  const nearbyDisplayedItems = useMemo(() => {
    if (expandedNearbyGroup) {
      return nearbyGroups[expandedNearbyGroup].items.map(toNearbyRecommendation);
    }
    return NEARBY_GROUP_SPECS.flatMap(spec =>
      nearbyGroups[spec.key].items.slice(0, NEARBY_GROUP_PREVIEW_LIMIT).map(toNearbyRecommendation),
    );
  }, [expandedNearbyGroup, nearbyGroups, toNearbyRecommendation]);

  const activeDistanceOrigin = filters.origin ?? nearestOrigin ?? nearbyOrigin;

  const rankedPlaces = useMemo(() => {
    const effectiveFilters = filters.origin ? filters : { ...filters, origin: activeDistanceOrigin };
    const rows = rankAndFilterPlaces({
      places: catalogPlaces, categories, tags, amenities: [], geographicUnits, destinations,
      filters: effectiveFilters, spaceReliability, locale, text,
    });
    if (sort === 'nearest') {
      // Missing coordinates (distanceKm === null) are pushed strictly to the end (P4-06).
      rows.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
    } else if (sort === 'rating') rows.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
    else if (sort === 'price') rows.sort((a, b) => (a.minPrice ?? Infinity) - (b.minPrice ?? Infinity));
    else if (aiItems.size) {
      rows.sort((a, b) => (aiItems.get(a.placeId)?.rank ?? Infinity) - (aiItems.get(b.placeId)?.rank ?? Infinity));
    }
    // In nearest mode while background pages are loading, re-sort automatically when complete (P4-1).
    if (lockedOrder && sort !== 'nearest') rows.sort((a, b) =>
      (lockedOrder.get(a.placeId) ?? Infinity) - (lockedOrder.get(b.placeId) ?? Infinity));
    return rows.map((row, i) => {
      const explanation = aiItems.get(row.placeId)?.explanation;
      const reasons = locale === 'en' ? explanation?.reasons_en : explanation?.reasons_vi;
      return { ...row, rank: i + 1, reasons: reasons?.length ? reasons.slice(0, 2) : row.reasons };
    });
  }, [catalogPlaces, categories, tags, geographicUnits, destinations, filters, activeDistanceOrigin, spaceReliability, locale, text, sort, aiItems, lockedOrder]);

  const lockResults = useCallback(() => {
    if (sort === 'nearest') return;
    ranking.lock();
    if (!lockedOrder && rankedPlaces.length) {
      setLockedOrder(new Map(rankedPlaces.map((row, i) => [row.placeId, i])));
    }
  }, [sort, ranking.lock, rankedPlaces, lockedOrder]);

  const totalPages = Math.max(1, Math.ceil(rankedPlaces.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const pagedPlaces = useMemo(
    () => rankedPlaces.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [rankedPlaces, safePage],
  );

  const registerCardRef = useCallback((placeId: string, node: HTMLElement | null) => {
    if (node) cardNodesRef.current.set(placeId, node);
    else cardNodesRef.current.delete(placeId);
  }, []);

  useEffect(() => {
    const reqId = rankingResponse?.recommendation_request_id;
    const activeSlice = showMap ? rankedPlaces : pagedPlaces;
    if (!reqId || activeSlice.length === 0 || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          const placeId = (entry.target as HTMLElement).dataset.placeId;
          if (!placeId || !aiItems.has(placeId)) continue;
          const dedupKey = `${reqId}:${placeId}`;
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            if (sentImpressionsRef.current.has(dedupKey) || dwellTimersRef.current.has(dedupKey)) continue;
            const timer = window.setTimeout(() => {
              dwellTimersRef.current.delete(dedupKey);
              if (sentImpressionsRef.current.has(dedupKey)) return;
              sentImpressionsRef.current.add(dedupKey);
              void sendImpressions(travel, sessionIdRef.current, [{
                idempotency_key: `imp:${reqId}:${placeId}`,
                recommendation_request_id: reqId,
                place_id: placeId,
                viewed_at: new Date().toISOString(),
              }]).catch(() => {});
            }, 400);
            dwellTimersRef.current.set(dedupKey, timer);
          } else {
            const pending = dwellTimersRef.current.get(dedupKey);
            if (pending !== undefined) {
              window.clearTimeout(pending);
              dwellTimersRef.current.delete(dedupKey);
            }
          }
        }
      },
      { threshold: 0.5 },
    );

    for (const item of activeSlice) {
      const node = cardNodesRef.current.get(item.placeId);
      if (node) observer.observe(node);
    }

    return () => {
      observer.disconnect();
      for (const t of dwellTimersRef.current.values()) window.clearTimeout(t);
      dwellTimersRef.current.clear();
    };
  }, [rankingResponse?.recommendation_request_id, rankedPlaces, pagedPlaces, showMap, travel]);

  const emitFeedback = useCallback(
    (placeId: string, actionType: 'CLICK' | 'ACCEPT' | 'SKIP' | 'ADD_TO_TRIP_CLICK' | 'FAVORITE_CLICK') => {
      const reqId = rankingResponse?.recommendation_request_id;
      if (!reqId || !aiItems.has(placeId)) return;
      void sendRankingFeedback(travel, {
        idempotency_key: `fb:${reqId}:${placeId}:${actionType}:${Date.now()}`,
        recommendation_request_id: reqId,
        place_id: placeId,
        action_type: actionType,
        occurred_at: new Date().toISOString(),
        session_id: sessionIdRef.current,
      }).catch(() => {});
    },
    [rankingResponse, aiItems, travel],
  );

  const activeMapItems = isNearbyDefaultMode ? nearbyDisplayedItems : rankedPlaces;
  const mapPoints = useMemo<MapPoint[]>(
    () =>
      activeMapItems
        .filter(item => validCoordinates(item.place.latitude, item.place.longitude))
        .map(item => ({
          id: item.placeId,
          name: `${item.rank}. ${item.name}`,
          address: item.address,
          latitude: Number(item.place.latitude),
          longitude: Number(item.place.longitude),
        })),
    [activeMapItems],
  );

  const scrollToResults = () => {
    document.getElementById('rec-results')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handlePageChange = (page: number) => {
    const next = Math.max(1, Math.min(totalPages, page));
    if (next === safePage) return;
    setCurrentPage(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleToggleFavorite = async (placeId: string) => {
    if (!isAuthenticated) {
      onNavigate('Tài khoản');
      return;
    }
    const next = !favoriteIds.has(placeId);
    setBusy(true);
    try {
      await travel.mutate('community', `/me/favorites/${placeId}`, {}, next ? 'PUT' : 'DELETE');
      setFavoriteIds(prev => {
        const updated = new Set(prev);
        if (next) updated.add(placeId);
        else updated.delete(placeId);
        return updated;
      });
      if (next) emitFeedback(placeId, 'FAVORITE_CLICK');
    } catch {
      // Failed mutation must not flip favorite state
    } finally {
      setBusy(false);
    }
  };

  const handleSelectPlace = async (place: Resource) => {
    const id = String(place.place_id ?? place.id ?? '');
    if (!id) return;
    savedScrollYRef.current = window.scrollY;
    emitFeedback(id, 'CLICK');
    setBusy(true);
    try {
      const full = await travel.place(id);
      const detailImg = typeof full.image_url === 'string' && full.image_url.trim() ? full.image_url : place.image_url;
      setSelectedPlace(
        hydratePlaceWithOpenData(
          {
            ...full,
            image_url: detailImg,
            image_author: full.image_author ?? place.image_author,
            image_license: full.image_license ?? place.image_license,
            commons_url: full.commons_url ?? place.commons_url,
          },
          openDataRef.current,
        ),
      );
      window.scrollTo({ top: 0, behavior: 'instant' });
    } catch {
      setSelectedPlace(hydratePlaceWithOpenData(place, openDataRef.current));
      window.scrollTo({ top: 0, behavior: 'instant' });
    } finally {
      setBusy(false);
    }
  };

  const handleOpenAddToTrip = (place: Resource) => {
    const id = String(place.place_id ?? place.id ?? '');
    if (id) emitFeedback(id, 'ADD_TO_TRIP_CLICK');
    setTripTargetPlace(place);
  };

  const handleCardFeedback = (placeId: string, action: 'ACCEPT' | 'SKIP') => {
    setFeedbackSent(prev => ({ ...prev, [placeId]: action }));
    emitFeedback(placeId, action);
  };

  const activeChips: Array<{ id: string; label: string; onRemove: () => void }> = [];
  if (filters.geographicUnitId) {
    const provUnit = unitMap.get(filters.geographicUnitId);
    const provLabel = provUnit ? localizedName(provUnit as Resource, locale) : filters.geographicUnitId;
    activeChips.push({
      id: 'province',
      label: provLabel,
      onRemove: () => setFilters(prev => ({ ...prev, locationQuery: '', geographicUnitId: '', destinationId: '' })),
    });
  }
  if (filters.destinationId) {
    const dest = destinations.find(d => getDestinationId(d as LocationRecord) === filters.destinationId);
    const areaLabel = dest ? localizedName(dest, locale) : filters.destinationId;
    activeChips.push({
      id: 'area',
      label: areaLabel,
      onRemove: () => setFilters(prev => ({ ...prev, locationQuery: '', destinationId: '' })),
    });
  }
  if (!filters.geographicUnitId && !filters.destinationId && selectedLocationLabel) {
    activeChips.push({
      id: 'location',
      label: selectedLocationLabel,
      onRemove: () => setFilters(prev => ({ ...prev, locationQuery: '', geographicUnitId: '', destinationId: '' })),
    });
  }
  if (filters.categoryId) {
    const cat = categories.find(row => String(row.category_id ?? row.id) === filters.categoryId);
    activeChips.push({
      id: `cat-${filters.categoryId}`,
      label: cat ? localizedName(cat, locale) : filters.categoryId,
      onRemove: () => setFilters(prev => ({ ...prev, categoryId: '' })),
    });
  }
  for (const expKey of filters.experiences) {
    const exp = EXPERIENCE_OPTIONS.find(e => e.key === expKey);
    activeChips.push({
      id: `exp-${expKey}`,
      label: exp ? (locale === 'en' ? exp.en : exp.vi) : expKey,
      onRemove: () => setFilters(prev => ({ ...prev, experiences: prev.experiences.filter(k => k !== expKey) })),
    });
  }
  if (filters.freeOnly || filters.budgetTier === 'FREE') {
    activeChips.push({
      id: 'free-only',
      label: text('Miễn phí', 'Free'),
      onRemove: () => setFilters(prev => ({ ...prev, freeOnly: false, budgetTier: prev.budgetTier === 'FREE' ? '' : prev.budgetTier })),
    });
  } else if (filters.minPrice || filters.maxPrice) {
    const lo = filters.minPrice ? formatCurrency(Number(filters.minPrice), 'VND') : '0 ₫';
    const hi = filters.maxPrice ? formatCurrency(Number(filters.maxPrice), 'VND') : '∞';
    activeChips.push({
      id: 'budget-range',
      label: `${lo} – ${hi}`,
      onRemove: () => setFilters(prev => ({ ...prev, budgetTier: '', minPrice: '', maxPrice: '' })),
    });
  } else if (filters.budgetTier) {
    const tier = BUDGET_TIER_OPTIONS.find(b => b.value === filters.budgetTier);
    activeChips.push({
      id: 'budget-tier',
      label: tier ? (locale === 'en' ? tier.en : tier.vi) : filters.budgetTier,
      onRemove: () => setFilters(prev => ({ ...prev, budgetTier: '', minPrice: '', maxPrice: '' })),
    });
  }
  if (filters.priceUnit) {
    activeChips.push({
      id: 'price-unit',
      label: formatPriceUnitSuffix(filters.priceUnit, locale),
      onRemove: () => setFilters(prev => ({ ...prev, priceUnit: '' })),
    });
  }
  if (filters.includeUnknownPrice) {
    activeChips.push({
      id: 'include-unknown-price',
      label: text('Gồm nơi chưa có giá', 'Includes unknown price'),
      onRemove: () => setFilters(prev => ({ ...prev, includeUnknownPrice: false })),
    });
  }
  if (filters.visitTime) {
    const slot = VISIT_TIME_SLOTS.find(v => v.value === filters.visitTime);
    activeChips.push({
      id: 'visit-time',
      label: slot ? (locale === 'en' ? slot.en : slot.vi) : filters.visitTime,
      onRemove: () => setFilters(prev => ({ ...prev, visitTime: '' })),
    });
  }
  if (filters.spaceType && spaceReliability.trusted) {
    activeChips.push({
      id: 'space',
      label: filters.spaceType === 'INDOOR' ? text('Trong nhà', 'Indoor') : text('Ngoài trời', 'Outdoor'),
      onRemove: () => setFilters(prev => ({ ...prev, spaceType: '' })),
    });
  }
  if (filters.minRating) {
    activeChips.push({
      id: 'rating',
      label: `${text('Từ', 'Min')} ${filters.minRating}★`,
      onRemove: () => setFilters(prev => ({ ...prev, minRating: '' })),
    });
  }
  if (filters.origin) {
    activeChips.push({
      id: 'origin',
      label: `${text('Trong', 'Within')} ${filters.radiusKm || '5'} km · ${filters.origin.label}`,
      onRemove: () => setFilters(prev => ({ ...prev, origin: null, radiusKm: '' })),
    });
  }

  const placeCountSummary = catalogLoading || collecting ? null : catalogPlaces.length;

  if (selectedPlace) {
    return (
      <>
        <PlaceDetailPage
          place={selectedPlace}
          travel={travel}
          onBack={() => {
            const y = savedScrollYRef.current;
            setSelectedPlace(null);
            requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'instant' }));
          }}
          onAddToTrip={place => handleOpenAddToTrip(place)}
          busy={isBusy}
        />
        <AddToTripModal
          place={tripTargetPlace}
          travel={travel}
          recommendationRequestId={aiItems.has(String(tripTargetPlace?.place_id ?? tripTargetPlace?.id)) ? rankingResponse?.recommendation_request_id ?? null : null}
          onClose={() => setTripTargetPlace(null)}
          onNavigateToAccount={() => onNavigate('Tài khoản')}
          onOpenTrip={() => onNavigate('Chuyến đi')}
        />
      </>
    );
  }

  return (
    <div data-ui-v2 className="st-container flex flex-col gap-6 py-8 lg:py-10">
      <header className="flex flex-col gap-1.5">
        <h1
          id="rec-hero-heading"
          aria-label={text('Gợi ý', 'Recommendations')}
          className="m-0 text-[28px] leading-[36px] font-bold tracking-[-0.02em] text-[var(--color-heading)] sm:text-[36px] sm:leading-[46px]"
        >
          {selectedLocationLabel
            ? text(`Gợi ý địa điểm tại ${selectedLocationLabel}`, `Recommendations in ${selectedLocationLabel}`)
            : text('Gợi ý địa điểm Việt Nam', 'Vietnam Recommendations')}
        </h1>
        <p className="m-0 text-[15px] leading-[22px] text-[var(--color-text-secondary)]">
          {placeCountSummary !== null
            ? text(
                `Khám phá ${placeCountSummary} địa điểm được xếp hạng kèm lý do phù hợp cho hành trình của bạn.`,
                `Explore ${placeCountSummary} places ranked with clear reasons tailored to your trip.`,
              )
            : text(
                'Chọn tỉnh/thành, khu vực, khung giờ hoặc ngân sách để tìm điểm đến phù hợp nhất.',
                'Choose a province, area, visit time, or budget to find the best matching places.',
              )}
        </p>
      </header>

      {/* Top filter bar + FilterSheet */}
      <RecommendationFilters
        filters={filters}
        categories={categories}
        geographicUnits={geographicUnits}
        destinations={destinations}
        places={catalogPlaces}
        locationOptions={locationOptions}
        spaceReliability={spaceReliability}
        showMap={showMap}
        sort={sort}
        nearestBusy={nearestBusy}
        totalCount={
          isNearbyDefaultMode
            ? expandedNearbyGroup
              ? nearbyGroups[expandedNearbyGroup].totalCount
              : nearbyGroups.PLAY.totalCount + nearbyGroups.FOOD.totalCount + nearbyGroups.STAY.totalCount
            : rankedPlaces.length
        }
        catalogLoading={catalogLoading}
        catalogError={catalogError}
        onToggleMap={() => { lockResults(); setShowMap(prev => !prev); }}
        onActivateNearest={handleActivateNearest}
        onChange={setFilters}
        onReset={() => {
          setFilters(INITIAL_FILTERS);
          setExpandedNearbyGroup(null);
          if (sort === 'nearest') setSort('recommended');
        }}
        onSearchSubmit={scrollToResults}
        externalModalOpen={filterDrawerOpen}
        onExternalModalOpenChange={setFilterDrawerOpen}
      />

      {/* Main Results */}
      <section onPointerDownCapture={lockResults} onKeyDownCapture={lockResults} onWheelCapture={lockResults} onTouchMoveCapture={lockResults} id="rec-results" aria-label={text('Danh sách gợi ý địa điểm', 'Recommended places')} className="flex flex-col gap-4">
        {isNearbyDefaultMode && (
          <NearbyOriginBar
            origin={nearbyOrigin}
            onChangeOrigin={next => {
              setNearbyOrigin(next);
            }}
          />
        )}

        {activeChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {activeChips.map(chip => (
              <Badge key={chip.id} variant="info" className="gap-1.5 py-1 pl-2.5 pr-1">
                <span>{chip.label}</span>
                <Button
                  type="button"
                  variant="subtle"
                  size="icon"
                  icon="x"
                  aria-label={`${text('Bỏ', 'Remove')} ${chip.label}`}
                  onClick={chip.onRemove}
                  className="h-6 w-6 min-h-6 min-w-6 rounded-full"
                />
              </Badge>
            ))}
            <Button
              type="button"
              variant="link"
              size="sm"
              onClick={() => {
                setFilters(INITIAL_FILTERS);
                setExpandedNearbyGroup(null);
              }}
            >
              {text('Xóa tất cả', 'Clear all')}
            </Button>
          </div>
        )}

        {!isNearbyDefaultMode && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select aria-label={text('Sắp xếp', 'Sort')} value={sort} className="rounded-xl border border-[var(--color-border-control)] bg-transparent px-3 py-2"
              onChange={event => {
                const nextSort = event.target.value;
                if (nextSort === 'nearest') handleActivateNearest();
                else {
                  setSort(nextSort);
                  setCurrentPage(1);
                }
              }}>
              <option value="recommended">{text('Phù hợp nhất', 'Best match')}</option>
              <option value="nearest">{text('Gần tôi nhất', 'Nearest to me')}</option>
              <option value="rating">{text('Đánh giá cao nhất', 'Highest rated')}</option>
              <option value="price">{text('Giá thấp nhất', 'Lowest price')}</option>
            </select>
            <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
              {sort === 'nearest' && collecting ? (
                <span data-testid="rec-nearest-provisional">
                  <Badge variant="warning">
                    {text('Kết quả tạm thời', 'Provisional results')}
                  </Badge>
                </span>
              ) : null}
              {sort === 'nearest' ? (
                <span data-testid="rec-distance-origin-label" className="text-[13px] text-[var(--color-text-secondary)]">
                  {text(`Đang tính từ: ${activeDistanceOrigin.label}`, `Measuring from: ${activeDistanceOrigin.label}`)}
                </span>
              ) : ranking.pending && rankedPlaces.length > 0 ? (
                <Button variant="outline" size="sm" onClick={() => { ranking.apply(); setCurrentPage(1); scrollToResults(); }}>
                  {text('Xem gợi ý mới', 'Show new recommendations')}
                </Button>
              ) : ranking.loading && rankedPlaces.length > 0 ? text('Đang tối ưu gợi ý…', 'Refining suggestions…') : null}
            </div>
          </div>
        )}
        {sort === 'nearest' && nearestGeoNotice && (
          <Card kind="subpanel" role="status" className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-[var(--status-warning-fg)]">
            <span>{nearestGeoNotice}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setFilterDrawerOpen(true)}>
              {text('Chọn địa chỉ / tâm khu vực', 'Choose address / area center')}
            </Button>
          </Card>
        )}
        {catalogError && <ErrorState message={catalogError} onRetry={() => void loadMetadata()} />}
        {catalogError && !activeMapItems.length ? null : catalogLoading || (!isNearbyDefaultMode && ranking.waiting) || (collecting && !activeMapItems.length) ? (
          <div
            aria-busy="true"
            aria-label={text('Đang tải danh sách gợi ý', 'Loading recommendations')}
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:gap-6"
          >
            {Array.from({ length: 6 }, (_, idx) => (
              <Skeleton key={idx} className="h-[380px] w-full rounded-[20px]" />
            ))}
          </div>
        ) : showMap ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[420px_minmax(0,1fr)] lg:items-start">
            <div className="flex flex-col gap-3">
              {activeMapItems.map(item => (
                <div
                  key={item.placeId}
                  data-place-id={item.placeId}
                  data-distance-km={item.distanceKm !== null ? item.distanceKm.toFixed(2) : undefined}
                  ref={node => registerCardRef(item.placeId, node)}
                >
                  <RecommendationCard
                    item={item}
                    variant="compact"
                    isFavorite={favoriteIds.has(item.placeId)}
                    isHighlighted={highlightedPlaceId === item.placeId}
                    feedbackState={feedbackSent[item.placeId]}
                    showMissingCoords={sort === 'nearest'}
                    busy={isBusy}
                    onSelect={place => void handleSelectPlace(place)}
                    onToggleFavorite={id => void handleToggleFavorite(id)}
                    onAddToTrip={place => handleOpenAddToTrip(place)}
                    onFeedback={!isNearbyDefaultMode && aiItems.has(item.placeId) ? handleCardFeedback : undefined}
                    onHover={id => setHighlightedPlaceId(id ?? '')}
                  />
                </div>
              ))}
            </div>

            <aside
              aria-label={text('Bản đồ địa điểm được xếp hạng', 'Map of ranked places')}
              className="flex flex-col gap-2 lg:sticky lg:top-[92px]"
            >
              <Card kind="panel" className="overflow-hidden">
                <div className="flex items-center justify-between border-b border-[var(--color-border)] px-4 py-2.5 text-[13px] font-semibold text-[var(--color-heading)]">
                  <span className="flex items-center gap-1.5">
                    <Icon name="map" size={15} />
                    {text(`Bản đồ ${mapPoints.length} điểm có tọa độ`, `Map of ${mapPoints.length} geocoded places`)}
                  </span>
                  <Button variant="link" size="sm" onClick={() => setShowMap(false)}>
                    {text('Đóng bản đồ', 'Close map')}
                  </Button>
                </div>
                <div className="h-[520px]">
                  <InteractiveMap
                    points={mapPoints}
                    selectedId={highlightedPlaceId}
                    enableClustering={true}
                    className="h-full rounded-none border-0"
                    onSelect={id => {
                      setHighlightedPlaceId(id);
                      const found = activeMapItems.find(r => r.placeId === id);
                      if (found) void handleSelectPlace(found.place);
                    }}
                  />
                </div>
              </Card>
            </aside>
          </div>
        ) : isNearbyDefaultMode ? (
          expandedNearbyGroup ? (
            (() => {
              const group = nearbyGroups[expandedNearbyGroup];
              const groupTitle = locale === 'en' ? group.spec.labelEn : group.spec.labelVi;
              const expandedItems = group.items.map(toNearbyRecommendation);
              return (
                <div data-testid="nearby-expanded-group" data-nearby-group={group.groupKey} className="flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        icon="arrowLeft"
                        onClick={() => setExpandedNearbyGroup(null)}
                      >
                        {text('Quay lại 3 nhóm', 'Back to 3 groups')}
                      </Button>
                      <h2 className="m-0 text-[22px] leading-[30px] font-bold text-[var(--color-heading)]">
                        {groupTitle}
                      </h2>
                      <span data-testid="nearby-active-radius" data-radius-km={group.radiusKmUsed}>
                        <Badge variant="info" className="tabular-nums">
                          {text(`Bán kính ${group.radiusKmUsed} km`, `Within ${group.radiusKmUsed} km`)}
                        </Badge>
                      </span>
                      <span className="text-[14px] text-[var(--color-text-secondary)]">
                        {text(`${group.totalCount} địa điểm`, `${group.totalCount} places`)}
                      </span>
                    </div>
                  </div>

                  {expandedItems.length === 0 ? (
                    <EmptyState
                      title={text(`Chưa có địa điểm ${groupTitle} trong bán kính 50 km`, `No ${groupTitle} places within 50 km`)}
                      description={text(
                        'Hãy thử đổi sang tâm thành phố khác hoặc chọn vị trí của bạn.',
                        'Try changing the city center or using your current location.',
                      )}
                    />
                  ) : (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:gap-6">
                      {expandedItems.map(item => (
                        <div
                          key={item.placeId}
                          data-place-id={item.placeId}
                          data-nearby-group={group.groupKey}
                          data-distance-km={item.distanceKm !== null ? item.distanceKm.toFixed(2) : undefined}
                        >
                          <RecommendationCard
                            item={item}
                            variant="catalog"
                            isFavorite={favoriteIds.has(item.placeId)}
                            isHighlighted={highlightedPlaceId === item.placeId}
                            busy={isBusy}
                            onSelect={place => void handleSelectPlace(place)}
                            onToggleFavorite={id => void handleToggleFavorite(id)}
                            onAddToTrip={place => handleOpenAddToTrip(place)}
                            onHover={id => setHighlightedPlaceId(id ?? '')}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()
          ) : (
            <div data-testid="nearby-three-groups" className="flex flex-col gap-8">
              {NEARBY_GROUP_SPECS.map(spec => {
                const group = nearbyGroups[spec.key];
                const groupTitle = locale === 'en' ? spec.labelEn : spec.labelVi;
                const previewItems = group.items.slice(0, NEARBY_GROUP_PREVIEW_LIMIT).map(toNearbyRecommendation);
                return (
                  <section
                    key={spec.key}
                    data-testid={`nearby-group-${spec.key}`}
                    data-nearby-group={spec.key}
                    data-radius-km={group.radiusKmUsed}
                    aria-label={groupTitle}
                    className="flex flex-col gap-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h2 className="m-0 text-[22px] leading-[30px] font-bold text-[var(--color-heading)]">
                          {groupTitle}
                        </h2>
                        <Badge variant="info" className="tabular-nums">
                          {text(`Bán kính ${group.radiusKmUsed} km`, `Within ${group.radiusKmUsed} km`)}
                        </Badge>
                        <span className="text-[13px] text-[var(--color-text-secondary)] tabular-nums">
                          {text(`${group.totalCount} địa điểm`, `${group.totalCount} places`)}
                        </span>
                      </div>
                      {group.totalCount > 0 && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-nearby-expand={spec.key}
                          onClick={() => {
                            setExpandedNearbyGroup(spec.key);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                        >
                          {text('Xem tất cả', 'View all')}
                        </Button>
                      )}
                    </div>

                    {previewItems.length === 0 ? (
                      <Card kind="subpanel" className="text-[14px] text-[var(--color-text-secondary)]">
                        {text(
                          `Chưa có địa điểm ${groupTitle} phù hợp trong bán kính 50 km từ ${nearbyOrigin.label}.`,
                          `No matching ${groupTitle} places within 50 km of ${nearbyOrigin.label}.`,
                        )}
                      </Card>
                    ) : (
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:gap-6">
                        {previewItems.map(item => (
                          <div
                            key={item.placeId}
                            data-place-id={item.placeId}
                            data-nearby-group={spec.key}
                            data-distance-km={item.distanceKm !== null ? item.distanceKm.toFixed(2) : undefined}
                          >
                            <RecommendationCard
                              item={item}
                              variant="catalog"
                              isFavorite={favoriteIds.has(item.placeId)}
                              isHighlighted={highlightedPlaceId === item.placeId}
                              busy={isBusy}
                              onSelect={place => void handleSelectPlace(place)}
                              onToggleFavorite={id => void handleToggleFavorite(id)}
                              onAddToTrip={place => handleOpenAddToTrip(place)}
                              onHover={id => setHighlightedPlaceId(id ?? '')}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )
        ) : rankedPlaces.length === 0 ? (
          <EmptyState
            title={text('Không có địa điểm phù hợp bộ lọc bắt buộc hiện tại', 'No destinations match the current hard filters')}
            description={text(
              'Hệ thống không tự động nới lỏng điều kiện bắt buộc. Bạn có thể bỏ từng điều kiện đang quá hẹp bên dưới hoặc xóa tất cả bộ lọc.',
              'Hard constraints are never silently relaxed. Remove any strict condition below or reset all filters.',
            )}
            action={
              <div className="flex flex-col items-center gap-3">
                {activeChips.length > 0 && (
                  <div className="flex flex-wrap items-center justify-center gap-2" data-testid="rec-empty-relax-list">
                    {activeChips.map(chip => (
                      <Button
                        key={`relax-${chip.id}`}
                        type="button"
                        variant="outline"
                        size="sm"
                        icon="x"
                        data-relax-filter={chip.id}
                        onClick={chip.onRemove}
                      >
                        {text(`Bỏ: ${chip.label}`, `Remove: ${chip.label}`)}
                      </Button>
                    ))}
                  </div>
                )}
                <Button variant="primary" onClick={() => { setFilters(INITIAL_FILTERS); setExpandedNearbyGroup(null); }}>
                  {text('Xóa tất cả bộ lọc', 'Reset all filters')}
                </Button>
              </div>
            }
          />
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:gap-6">
              {pagedPlaces.map(item => (
                <div
                  key={item.placeId}
                  data-place-id={item.placeId}
                  data-distance-km={item.distanceKm !== null ? item.distanceKm.toFixed(2) : undefined}
                  ref={node => registerCardRef(item.placeId, node)}
                >
                  <RecommendationCard
                    item={item}
                    variant="catalog"
                    isFavorite={favoriteIds.has(item.placeId)}
                    isHighlighted={highlightedPlaceId === item.placeId}
                    feedbackState={feedbackSent[item.placeId]}
                    showMissingCoords={sort === 'nearest'}
                    busy={isBusy}
                    onSelect={place => void handleSelectPlace(place)}
                    onToggleFavorite={id => void handleToggleFavorite(id)}
                    onAddToTrip={place => handleOpenAddToTrip(place)}
                    onFeedback={aiItems.has(item.placeId) ? handleCardFeedback : undefined}
                    onHover={id => setHighlightedPlaceId(id ?? '')}
                  />
                </div>
              ))}
            </div>

            <Pagination
              currentPage={safePage}
              totalPages={totalPages}
              onPageChange={handlePageChange}
              ariaLabel={text('Phân trang kết quả', 'Results pagination')}
              className="pt-2"
            />

          </>
        )}
      </section>

      <AddToTripModal
        place={tripTargetPlace}
        travel={travel}
        recommendationRequestId={aiItems.has(String(tripTargetPlace?.place_id ?? tripTargetPlace?.id)) ? rankingResponse?.recommendation_request_id ?? null : null}
        onClose={() => setTripTargetPlace(null)}
        onNavigateToAccount={() => onNavigate('Tài khoản')}
        onOpenTrip={() => onNavigate('Chuyến đi')}
      />
    </div>
  );
}
