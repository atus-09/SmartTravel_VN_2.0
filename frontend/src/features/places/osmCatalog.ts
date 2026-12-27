import type { Resource } from '../../shared/api';
import { normalizePriceUnit, placeMatchesPriceCriteria } from '../../shared/pricing/priceOverlap';

function normalize(value: string): string {
  return value
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .trim();
}

/** Exact 29 legacy landmark names from backend/infra/seed_demo.py. */
export const LEGACY_DEMO_PLACE_NAMES = new Set<string>(
  [
    'Hồ Hoàn Kiếm',
    'Văn Miếu Quốc Tử Giám',
    'Bảo tàng Dân tộc học Việt Nam',
    'Chợ Đồng Xuân',
    'Phố ẩm thực Tống Duy Tân',
    'Dinh Độc Lập',
    'Bảo tàng Chứng tích Chiến tranh',
    'Chợ Bến Thành',
    'Phố đi bộ Nguyễn Huệ',
    'Bến Bạch Đằng',
    'Bãi biển Mỹ Khê',
    'Danh thắng Ngũ Hành Sơn',
    'Cầu Rồng',
    'Chợ Hàn',
    'Bảo tàng Điêu khắc Chăm Đà Nẵng',
    'Phố cổ Hội An',
    'Đại Nội Huế',
    'Chùa Thiên Mụ',
    'Chợ Đông Ba',
    'Làng hương Thủy Xuân',
    'Hồ Xuân Hương',
    'Thác Datanla',
    'Đồi chè Cầu Đất',
    'Vườn hoa thành phố Đà Lạt',
    'Vịnh Hạ Long',
    'Bảo tàng Quảng Ninh',
    'Bãi biển Bãi Cháy',
    'Làng chài Cửa Vạn',
    'Nhà thờ Lớn Hà Nội',
  ].map(normalize),
);

const LEGACY_DEMO_DESCRIPTIONS = new Map<string, string>([
  [normalize('Hồ Hoàn Kiếm'), normalize('Lối dạo quanh hồ nằm giữa khu phố cổ và khu hành chính trung tâm; có thể kết hợp ngắm Tháp Rùa và cầu Thê Húc từ bờ hồ.')],
  [normalize('Văn Miếu Quốc Tử Giám'), normalize('Quần thể sân trong, hồ Văn và bia tiến sĩ kể lại lịch sử giáo dục Nho học; nên dành thời gian đọc bảng giới thiệu ở từng khu.')],
  [normalize('Bảo tàng Dân tộc học Việt Nam'), normalize('Không gian trong nhà giới thiệu văn hóa các dân tộc, còn khu ngoài trời có nhà truyền thống; khuôn viên rộng nên đi giày dễ bước.')],
  [normalize('Chợ Đồng Xuân'), normalize('Khu chợ trong nhà nhiều tầng với quầy hàng gia dụng và vải vóc; các lối chính đông hơn vào buổi sáng và cuối tuần.')],
  [normalize('Phố ẩm thực Tống Duy Tân'), normalize('Dãy quán ăn gần khu phố cổ có lựa chọn món nóng buổi tối; giá và chỗ ngồi thay đổi theo từng quán.')],
  [normalize('Dinh Độc Lập'), normalize('Các phòng tiếp khách, phòng họp và khu tầng hầm cho thấy nhiều lớp lịch sử hiện đại; tuyến tham quan có nhiều cầu thang.')],
  [normalize('Bảo tàng Chứng tích Chiến tranh'), normalize('Các phòng trưng bày lưu tư liệu và hiện vật về chiến tranh; nội dung có thể nặng cảm xúc và cần thời gian đọc.')],
  [normalize('Chợ Bến Thành'), normalize('Khu chợ trung tâm có quầy thực phẩm, quà lưu niệm và hàng thủ công; nên hỏi giá trước khi mua và chú ý lối đi đông.')],
  [normalize('Phố đi bộ Nguyễn Huệ'), normalize('Quảng trường lát đá nối trụ sở UBND thành phố với bến Bạch Đằng; buổi tối có nhiều người dạo bộ và biểu diễn đường phố.')],
  [normalize('Bến Bạch Đằng'), normalize('Dải công viên ven sông có ghế nghỉ và lối đi bộ; khách có thể quan sát tàu thuyền mà không cần mua vé dịch vụ.')],
  [normalize('Bãi biển Mỹ Khê'), normalize('Bờ cát dài thuận tiện cho tản bộ và ngắm biển; nắng giữa trưa mạnh nên nên chuẩn bị nước và đồ che nắng.')],
  [normalize('Danh thắng Ngũ Hành Sơn'), normalize('Các ngọn núi đá vôi có lối bậc, hang và điểm nhìn ra biển; một số đoạn dốc không phù hợp nếu khó đi cầu thang.')],
  [normalize('Cầu Rồng'), normalize('Cây cầu bắc qua sông Hàn có lối ngắm cảnh ở hai bờ; khu vực ven sông đông hơn vào các tối cuối tuần có sự kiện.')],
  [normalize('Chợ Hàn'), normalize('Chợ gần sông Hàn bán đặc sản đóng gói, trái cây và đồ dùng; nên kiểm tra nhãn và hỏi rõ khối lượng trước khi mua.')],
  [normalize('Bảo tàng Điêu khắc Chăm Đà Nẵng'), normalize('Bộ sưu tập điêu khắc Chăm được sắp theo thời kỳ và địa điểm khai quật; chú giải giúp nối các hiện vật với bối cảnh kiến trúc.')],
  [normalize('Phố cổ Hội An'), normalize('Các tuyến phố ven sông có nhà gỗ, hội quán và cửa hiệu thủ công; buổi tối đẹp nhưng dòng người dày ở những ngõ chính.')],
  [normalize('Đại Nội Huế'), normalize('Hoàng thành có nhiều cổng, sân và cung điện trong một khuôn viên lớn; cần vài giờ nếu muốn đi trọn tuyến ngoài trời.')],
  [normalize('Chùa Thiên Mụ'), normalize('Ngôi chùa trên đồi nhìn xuống sông Hương có tháp Phước Duyên và sân vườn yên tĩnh; đường xuống bến có bậc đá.')],
  [normalize('Chợ Đông Ba'), normalize('Chợ lâu đời cạnh sông Hương có khu hàng ăn và quầy đặc sản Huế; lối đi nhỏ nên giữ đồ cá nhân gọn khi đông khách.')],
  [normalize('Làng hương Thủy Xuân'), normalize('Các bó hương nhiều màu được phơi dọc con đường làng; có thể hỏi người làm nghề về công đoạn se hương trước khi chụp ảnh.')],
  [normalize('Hồ Xuân Hương'), normalize('Vòng hồ ở trung tâm Đà Lạt thích hợp cho một quãng đi bộ nhẹ; sương và mưa chiều có thể làm mặt đường trơn.')],
  [normalize('Thác Datanla'), normalize('Lối đi xuyên rừng dẫn tới các tầng thác và điểm ngắm nước; thời gian chờ dịch vụ vui chơi có thể dài vào ngày nghỉ.')],
  [normalize('Đồi chè Cầu Đất'), normalize('Các luống chè trên đồi mở ra tầm nhìn rộng, thường có sương sớm; đường từ trung tâm thành phố khá xa.')],
  [normalize('Vườn hoa thành phố Đà Lạt'), normalize('Các luống hoa thay đổi theo mùa trong khuôn viên có lối đi lát; cảnh quan phụ thuộc thời điểm chăm sóc và thời tiết.')],
  [normalize('Vịnh Hạ Long'), normalize('Các tuyến tàu đi qua đảo đá vôi và hang trên vịnh; lịch trình phụ thuộc thời tiết nên nên chừa thời gian dự phòng.')],
  [normalize('Bảo tàng Quảng Ninh'), normalize('Tòa nhà ven biển có các tầng trưng bày về thiên nhiên, khai khoáng và đời sống địa phương; dành thời gian cho khu hiện vật than.')],
  [normalize('Bãi biển Bãi Cháy'), normalize('Bãi cát đô thị gần khu dịch vụ, thuận tiện đi dạo buổi chiều; tiện ích và mật độ khách thay đổi theo mùa.')],
  [normalize('Làng chài Cửa Vạn'), normalize('Cụm nhà nổi giữa vịnh giúp hình dung nếp sống làng chài; chuyến thuyền và mặt nước phụ thuộc điều kiện thời tiết.')],
  [normalize('Nhà thờ Lớn Hà Nội'), normalize('Công trình đá nằm giữa các phố nhỏ của khu trung tâm; có thể ngắm kiến trúc từ quảng trường bên ngoài khi không vào khuôn viên.')],
]);

const CANONICAL_CATEGORY_META: Record<string, { code: string; name_en: string }> = {
  [normalize('Điểm tham quan')]: { code: 'attraction', name_en: 'Attraction' },
  [normalize('Danh lam thắng cảnh')]: { code: 'scenic', name_en: 'Scenic spot' },
  [normalize('Bảo tàng')]: { code: 'museum', name_en: 'Museum' },
  [normalize('Nhà hàng')]: { code: 'restaurant', name_en: 'Restaurant' },
  [normalize('Cà phê')]: { code: 'cafe', name_en: 'Cafe' },
  [normalize('Ẩm thực')]: { code: 'cuisine', name_en: 'Local cuisine' },
  [normalize('Khách sạn')]: { code: 'hotel', name_en: 'Hotel' },
  [normalize('Homestay')]: { code: 'homestay', name_en: 'Homestay' },
  [normalize('Nhà nghỉ')]: { code: 'guesthouse', name_en: 'Guesthouse' },
  [normalize('Hostel')]: { code: 'hostel', name_en: 'Hostel' },
  [normalize('Nhà nghỉ bình dân')]: { code: 'motel', name_en: 'Motel' },
  [normalize('Căn hộ')]: { code: 'apartment', name_en: 'Apartment' },
};

export function isSyntheticFixtureSuite(row: Resource): boolean {
  const id = String(row.place_id ?? row.id ?? '');
  const name = String(row.name ?? '');
  return id.startsWith('synthetic') || id.startsWith('fixture-') || /\bsynthetic\b/i.test(name);
}

export function isTestPlaceRecord(row: Resource): boolean {
  const name = String(row.name ?? '');
  return (
    isSyntheticFixtureSuite(row) ||
    /^(?:integration\b|P0\d(?:[\s_-]|$)|test[\s_-]|[0-9a-f]{8}-[0-9a-f]{4}-)/i.test(name)
  );
}

export function isLegacySeededDemoPlace(row: Resource, openDataPlaces: Resource[] = []): boolean {
  if (row.source === 'geofabrik-osm' || typeof row.external_id === 'string') return false;
  const normName = normalize(String(row.name_vi ?? row.name ?? ''));
  const expectedLegacyDesc = LEGACY_DEMO_DESCRIPTIONS.get(normName);
  if (!expectedLegacyDesc) return false;

  // Only treat rows with the exact legacy seed_demo.py description (and no media) as legacy demo;
  // never strip real DB places imported for the 4 new regions or matching OpenData without that marker.
  const hasMedia = Array.isArray(row.media_keys) && row.media_keys.length > 0;
  if (hasMedia) return false;

  const desc = normalize(String(row.description ?? ''));
  if (desc === expectedLegacyDesc) return true;

  if (openDataPlaces.length > 0 && findMatchingOpenDataPlace(row, openDataPlaces)) {
    return false;
  }
  return false;
}

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

let openDataCachePromise: Promise<Resource[]> | null = null;

interface OpenDataIndex {
  byPlaceId: Map<string, Resource>;
  byExternalId: Map<string, Resource>;
  byNormName: Map<string, Resource[]>;
}

const openDataIndexCache = new WeakMap<Resource[], OpenDataIndex>();

function getOpenDataIndex(openDataPlaces: Resource[]): OpenDataIndex {
  let index = openDataIndexCache.get(openDataPlaces);
  if (index) return index;

  const byPlaceId = new Map<string, Resource>();
  const byExternalId = new Map<string, Resource>();
  const byNormName = new Map<string, Resource[]>();

  for (const op of openDataPlaces) {
    const pid = String(op.place_id ?? op.id ?? '').trim();
    if (pid && !byPlaceId.has(pid)) byPlaceId.set(pid, op);
    const extId = typeof op.external_id === 'string' ? op.external_id.trim() : '';
    if (extId && !byExternalId.has(extId)) byExternalId.set(extId, op);
    const normName = normalize(String(op.name ?? ''));
    if (normName) {
      const bucket = byNormName.get(normName);
      if (bucket) bucket.push(op);
      else byNormName.set(normName, [op]);
    }
  }

  index = { byPlaceId, byExternalId, byNormName };
  openDataIndexCache.set(openDataPlaces, index);
  return index;
}

export async function loadOpenDataPlaces(): Promise<Resource[]> {
  if (!openDataCachePromise) {
    openDataCachePromise = fetch('/data/osm-places.json')
      .then(async resp => {
        if (!resp.ok) return [];
        const data: unknown = await resp.json();
        return Array.isArray(data) ? (data as Resource[]) : [];
      })
      .catch(() => [])
      .then(rows => {
        if (!rows.length) openDataCachePromise = null;
        return rows;
      });
  }
  return openDataCachePromise;
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function findMatchingOpenDataPlace(place: Resource, openDataPlaces: Resource[]): Resource | undefined {
  if (!openDataPlaces.length || isSyntheticFixtureSuite(place)) return undefined;

  const index = getOpenDataIndex(openDataPlaces);
  const pid = String(place.place_id ?? place.id ?? '').trim();
  if (pid) {
    const byPid = index.byPlaceId.get(pid);
    if (byPid) return byPid;
  }
  const extId = typeof place.external_id === 'string' ? place.external_id.trim() : '';
  if (extId) {
    const byExt = index.byExternalId.get(extId);
    if (byExt) return byExt;
  }

  const candidateNames = [place.name_vi, place.name, place.place_name, place.name_en]
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .map(normalize);
  if (!candidateNames.length) return undefined;

  const clat = Number(place.latitude);
  const clon = Number(place.longitude);
  const hasCoords = place.latitude != null && place.longitude != null && Number.isFinite(clat) && Number.isFinite(clon);

  const nameMatches: Resource[] = [];
  for (const name of candidateNames) {
    const bucket = index.byNormName.get(name);
    if (!bucket) continue;
    for (const op of bucket) {
      if (hasCoords && distanceKm(clat, clon, Number(op.latitude), Number(op.longitude)) <= 0.35) {
        return op;
      }
      nameMatches.push(op);
    }
  }

  if (nameMatches.length === 1) return nameMatches[0];
  return nameMatches.find(op => nonEmptyString(op.image_url) !== '');
}

export function hydratePlaceWithOpenData(place: Resource, openDataPlaces: Resource[]): Resource {
  if (!openDataPlaces.length || isSyntheticFixtureSuite(place)) return place;
  const match = findMatchingOpenDataPlace(place, openDataPlaces);
  if (!match) return place;

  const hasImageUrl = nonEmptyString(place.image_url) !== '';
  const matchImageUrl = nonEmptyString(match.image_url);

  return {
    ...place,
    province: place.province ?? match.province,
    country: place.country ?? match.country,
    category_name: place.category_name ?? match.category_name,
    price_unit: place.price_unit ?? match.price_unit ?? null,
    ...(hasImageUrl || !matchImageUrl
      ? {}
      : {
          image_url: matchImageUrl,
          image_author: place.image_author ?? match.image_author,
          image_license: place.image_license ?? match.image_license,
          commons_url: place.commons_url ?? match.commons_url,
        }),
  };
}

export function hydratePlacesWithOpenData(places: Resource[], openDataPlaces: Resource[]): Resource[] {
  if (!openDataPlaces.length || places.some(isSyntheticFixtureSuite)) return places;
  return places.map(place => hydratePlaceWithOpenData(place, openDataPlaces));
}

export function mergeCatalogWithOpenData(params: {
  catalogPlaces: Resource[];
  openDataPlaces: Resource[];
  categories: Resource[];
  geographicUnits: Resource[];
  destinations?: Resource[];
}): {
  places: Resource[];
  categories: Resource[];
  geographicUnits: Resource[];
  destinations: Resource[];
} {
  const {
    catalogPlaces,
    openDataPlaces,
    categories,
    geographicUnits,
    destinations = [],
  } = params;

  // Never alter isolated synthetic fixture test runs or runs with empty OpenData
  if (!openDataPlaces.length || catalogPlaces.some(isSyntheticFixtureSuite)) {
    return { places: catalogPlaces, categories, geographicUnits, destinations };
  }

  const openDataIndex = getOpenDataIndex(openDataPlaces);
  const isMatchedOpenDataPlace = (cp: Resource) => {
    const cName = normalize(String(cp.name_vi ?? cp.name ?? ''));
    const clat = Number(cp.latitude);
    const clon = Number(cp.longitude);
    if (!Number.isFinite(clat) || !Number.isFinite(clon)) return false;
    const bucket = openDataIndex.byNormName.get(cName);
    return Boolean(
      bucket?.some(op => distanceKm(clat, clon, Number(op.latitude), Number(op.longitude)) <= 0.35),
    );
  };

  // Strip the 29 legacy seed_demo places only once OSM places exist in catalog DB;
  // isolated P02 local CI DBs start with only seed_demo rows needed for smoke writes.
  const hasImportedOsmPlaces = catalogPlaces.some(
    cp => !isTestPlaceRecord(cp) && !isLegacySeededDemoPlace(cp, openDataPlaces) && isMatchedOpenDataPlace(cp),
  );
  const activeCatalogPlaces = catalogPlaces.filter(
    cp => !isTestPlaceRecord(cp) && (!hasImportedOsmPlaces || !isLegacySeededDemoPlace(cp, openDataPlaces)),
  );

  const nextCategories = [...categories];
  const categoryIdByNorm = new Map<string, string>();
  const categoryIdByCode = new Map<string, string>();
  for (const c of nextCategories) {
    const id = String(c.category_id ?? c.id ?? '');
    if (!id) continue;
    if (typeof c.code === 'string' && c.code.trim()) {
      categoryIdByCode.set(c.code.trim().toLowerCase(), id);
    }
    if (c.name) categoryIdByNorm.set(normalize(String(c.name)), id);
    if (c.name_vi) categoryIdByNorm.set(normalize(String(c.name_vi)), id);
  }

  const ensureCategoryId = (name: string): string => {
    const norm = normalize(name);
    const meta = CANONICAL_CATEGORY_META[norm];
    if (meta && categoryIdByCode.has(meta.code)) return categoryIdByCode.get(meta.code)!;
    const existing = categoryIdByNorm.get(norm);
    if (existing) return existing;
    const virtualId = `osm-cat-${norm.replace(/[^a-z0-9]+/g, '-')}`;
    categoryIdByNorm.set(norm, virtualId);
    if (meta?.code) categoryIdByCode.set(meta.code, virtualId);
    nextCategories.push({
      category_id: virtualId,
      id: virtualId,
      ...(meta?.code ? { code: meta.code } : {}),
      name,
      name_vi: name,
      name_en: meta?.name_en ?? name,
      active: true,
    });
    return virtualId;
  };

  const nextGeos = [...geographicUnits];
  const countryIdByNorm = new Map<string, string>();
  const provinceIdByNorm = new Map<string, string>();
  for (const g of nextGeos) {
    const id = String(g.geographic_unit_id ?? g.id ?? '');
    if (!id) continue;
    const level = String(g.level ?? '');
    const target = level === 'COUNTRY' ? countryIdByNorm : level === 'PROVINCE' ? provinceIdByNorm : null;
    if (!target) continue;
    if (g.name) target.set(normalize(String(g.name)), id);
    if (g.name_vi) target.set(normalize(String(g.name_vi)), id);
    if (Array.isArray(g.aliases)) {
      for (const a of g.aliases) {
        if (typeof a === 'string' && a.trim()) target.set(normalize(a), id);
      }
    }
  }

  const ensureGeoId = (province: string, country: string): string => {
    const countryNorm = normalize(country);
    let countryId = countryIdByNorm.get(countryNorm);
    if (!countryId) {
      countryId = `osm-country-${countryNorm.replace(/[^a-z0-9]+/g, '-')}`;
      countryIdByNorm.set(countryNorm, countryId);
      nextGeos.push({
        geographic_unit_id: countryId,
        id: countryId,
        name: country,
        name_vi: country,
        name_en: country === 'Pháp' ? 'France' : country === 'Việt Nam' ? 'Vietnam' : country,
        level: 'COUNTRY',
        parent_id: null,
      });
    }
    const provNorm = normalize(province);
    const existingProv = provinceIdByNorm.get(provNorm);
    if (existingProv) return existingProv;
    const provId = `osm-prov-${provNorm.replace(/[^a-z0-9]+/g, '-')}`;
    provinceIdByNorm.set(provNorm, provId);
    nextGeos.push({
      geographic_unit_id: provId,
      id: provId,
      name: province,
      name_vi: province,
      name_en: province,
      level: 'PROVINCE',
      parent_id: countryId,
    });
    return provId;
  };

  // Match genuinely new DB catalog places 1-to-1 with Commons metadata if missing image
  const mergedPlaces: Resource[] = activeCatalogPlaces.map(cp => hydratePlaceWithOpenData(cp, openDataPlaces));
  const mergedByNormName = new Map<string, Resource[]>();
  for (const mp of mergedPlaces) {
    const mName = normalize(String(mp.name_vi ?? mp.name ?? ''));
    if (!mName) continue;
    const list = mergedByNormName.get(mName);
    if (list) list.push(mp);
    else mergedByNormName.set(mName, [mp]);
  }

  for (const op of openDataPlaces) {
    const oName = normalize(String(op.name ?? ''));
    const olat = Number(op.latitude);
    const olon = Number(op.longitude);
    const candidates = mergedByNormName.get(oName);
    const duplicate = Boolean(
      candidates?.some(mp => {
        const mlat = Number(mp.latitude);
        const mlon = Number(mp.longitude);
        return Number.isFinite(mlat) && Number.isFinite(mlon) && distanceKm(olat, olon, mlat, mlon) <= 0.35;
      }),
    );
    if (duplicate) continue;

    const catName = String(op.category_name ?? 'Danh lam thắng cảnh');
    const catId = ensureCategoryId(catName);
    const prov = String(op.province ?? 'Việt Nam');
    const country = String(op.country ?? 'Việt Nam');
    const geoId = ensureGeoId(prov, country);

    mergedPlaces.push({
      ...op,
      category_ids: [catId],
      geographic_unit_id: geoId,
      destination_ids: Array.isArray(op.destination_ids) ? op.destination_ids : [],
      tag_ids: Array.isArray(op.tag_ids) ? op.tag_ids : [],
      amenity_ids: Array.isArray(op.amenity_ids) ? op.amenity_ids : [],
    });
  }

  // Keep only categories, geographic units (plus parent ancestors), and destinations used by active places
  const usedCategoryIds = new Set<string>();
  const usedGeoIds = new Set<string>();
  const usedDestIds = new Set<string>();
  const geoById = new Map(nextGeos.map(g => [String(g.geographic_unit_id ?? g.id ?? ''), g]));

  for (const p of mergedPlaces) {
    if (Array.isArray(p.category_ids)) {
      for (const cid of p.category_ids) usedCategoryIds.add(String(cid));
    }
    if (p.geographic_unit_id) {
      let curr: string | null = String(p.geographic_unit_id);
      const seen = new Set<string>();
      while (curr && !seen.has(curr)) {
        seen.add(curr);
        usedGeoIds.add(curr);
        const unit = geoById.get(curr);
        curr = unit?.parent_id ? String(unit.parent_id) : null;
      }
    }
    if (Array.isArray(p.destination_ids)) {
      for (const did of p.destination_ids) usedDestIds.add(String(did));
    }
  }

  const prunedCategories = nextCategories.filter(c =>
    usedCategoryIds.has(String(c.category_id ?? c.id ?? '')),
  );
  const prunedGeos = nextGeos.filter(g =>
    usedGeoIds.has(String(g.geographic_unit_id ?? g.id ?? '')),
  );
  const prunedDestinations = destinations.filter(d =>
    usedDestIds.has(String(d.destination_id ?? d.id ?? '')),
  );

  return {
    places: mergedPlaces,
    categories: prunedCategories,
    geographicUnits: prunedGeos,
    destinations: prunedDestinations,
  };
}

export function filterPlacesLocally(
  places: Resource[],
  criteria: {
    query?: string;
    categoryId?: string;
    filters?: Record<string, string>;
  },
  geographicUnits: Resource[] = [],
): Resource[] {
  const qNorm = normalize(criteria.query ?? '');
  const categoryId = criteria.categoryId ?? '';
  const f = criteria.filters ?? {};
  const unitMap = new Map(
    geographicUnits.map(u => [String(u.geographic_unit_id ?? u.id ?? ''), u]),
  );

  const matchesGeo = (placeGeoId: string, targetGeoId: string): boolean => {
    let curr: string | null = placeGeoId;
    const seen = new Set<string>();
    while (curr && !seen.has(curr)) {
      if (curr === targetGeoId) return true;
      seen.add(curr);
      const unit = unitMap.get(curr);
      curr = unit?.parent_id ? String(unit.parent_id) : null;
    }
    return false;
  };

  const minPrice = f.minPrice ? Number(f.minPrice) : null;
  const maxPrice = f.maxPrice ? Number(f.maxPrice) : null;
  const minRating = f.minRating ? Number(f.minRating) : null;
  const lat = f.lat ? Number(f.lat) : null;
  const lon = f.lon ? Number(f.lon) : null;
  const radiusKm = f.radiusM ? Number(f.radiusM) / 1000 : null;

  return places.filter(p => {
    if (categoryId) {
      const catIds = Array.isArray(p.category_ids) ? p.category_ids.map(String) : [];
      if (!catIds.includes(categoryId)) return false;
    }
    if (f.geographicUnitId) {
      if (!matchesGeo(String(p.geographic_unit_id ?? ''), f.geographicUnitId)) return false;
    }
    if (f.destinationId) {
      const destIds = Array.isArray(p.destination_ids) ? p.destination_ids.map(String) : [];
      if (!destIds.includes(f.destinationId)) return false;
    }
    if (qNorm) {
      const geoLabels: string[] = [];
      let currGeo: string | null = p.geographic_unit_id ? String(p.geographic_unit_id) : null;
      const seenGeo = new Set<string>();
      while (currGeo && !seenGeo.has(currGeo)) {
        seenGeo.add(currGeo);
        const unit = unitMap.get(currGeo);
        if (unit) {
          for (const key of ['name', 'name_vi', 'name_en'] as const) {
            if (typeof unit[key] === 'string') geoLabels.push(unit[key]);
          }
          currGeo = unit.parent_id ? String(unit.parent_id) : null;
        } else {
          currGeo = null;
        }
      }
      const haystack = normalize(
        [p.name, p.name_vi, p.name_en, p.address, p.province, p.country, p.category_name, p.description, ...geoLabels]
          .filter(v => typeof v === 'string')
          .join(' '),
      );
      if (!haystack.includes(qNorm)) return false;
    }
    const hasPriceQuery = (minPrice !== null && Number.isFinite(minPrice))
      || (maxPrice !== null && Number.isFinite(maxPrice))
      || Boolean(f.priceUnit)
      || f.freeOnly === 'true';
    if (hasPriceQuery) {
      if (!placeMatchesPriceCriteria(p, {
        minPrice: minPrice !== null && Number.isFinite(minPrice) ? minPrice : null,
        maxPrice: maxPrice !== null && Number.isFinite(maxPrice) ? maxPrice : null,
        priceUnit: normalizePriceUnit(f.priceUnit),
        freeOnly: f.freeOnly === 'true',
        includeUnknownPrice: f.includeUnknownPrice === 'true',
        currency: 'VND',
      })) return false;
    }
    if (minRating !== null && Number.isFinite(minRating)) {
      const rating = Number(p.rating_avg ?? 0);
      if (!Number.isFinite(rating) || rating < minRating) return false;
    }
    if (lat !== null && lon !== null && radiusKm !== null && Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(radiusKm)) {
      const plat = Number(p.latitude);
      const plon = Number(p.longitude);
      if (!Number.isFinite(plat) || !Number.isFinite(plon) || distanceKm(lat, lon, plat, plon) > radiusKm) {
        return false;
      }
    }
    return true;
  });
}
