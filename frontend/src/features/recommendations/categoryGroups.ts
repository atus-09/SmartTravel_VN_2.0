export type NearbyGroupKey = 'PLAY' | 'FOOD' | 'STAY';
export type CanonicalPriceUnit = 'PER_ITEM' | 'PER_PERSON' | 'PER_TICKET' | 'PER_VISIT' | 'PER_NIGHT';

export interface CategoryGroupSpec {
  key: NearbyGroupKey;
  labelVi: string;
  labelEn: string;
  codes: readonly string[];
  maxBudgetVnd: number;
  expectedPriceUnit: CanonicalPriceUnit;
}

export const NEARBY_GROUP_SPECS: readonly CategoryGroupSpec[] = [
  {
    key: 'PLAY',
    labelVi: 'Vui chơi',
    labelEn: 'Explore & play',
    codes: ['attraction', 'museum', 'scenic'],
    maxBudgetVnd: 100_000,
    expectedPriceUnit: 'PER_PERSON',
  },
  {
    key: 'FOOD',
    labelVi: 'Ăn uống',
    labelEn: 'Food & drink',
    codes: ['restaurant', 'cafe', 'cuisine'],
    maxBudgetVnd: 100_000,
    expectedPriceUnit: 'PER_PERSON',
  },
  {
    key: 'STAY',
    labelVi: 'Nghỉ dưỡng',
    labelEn: 'Stays',
    codes: ['hotel', 'homestay', 'guesthouse', 'hostel', 'motel', 'apartment'],
    maxBudgetVnd: 500_000,
    expectedPriceUnit: 'PER_NIGHT',
  },
];

const CODE_TO_GROUP = new Map<string, NearbyGroupKey>();
for (const spec of NEARBY_GROUP_SPECS) {
  for (const code of spec.codes) {
    CODE_TO_GROUP.set(code, spec.key);
  }
}

export const ALL_CANONICAL_CATEGORY_CODES: readonly string[] = NEARBY_GROUP_SPECS.flatMap(spec => spec.codes);

// Narrow fallback strictly for canonical seeded UUIDs from Catalog migration V12.
const LEGACY_UUID_TO_CODE: Record<string, string> = {
  '20000000-0000-0000-0000-000000000001': 'attraction',
  '20000000-0000-0000-0000-000000000002': 'restaurant',
  '20000000-0000-0000-0000-000000000003': 'hotel',
  '20000000-0000-0000-0000-000000000004': 'museum',
  '20000000-0000-0000-0000-000000000005': 'scenic',
  '20000000-0000-0000-0000-000000000006': 'cafe',
  '20000000-0000-0000-0000-000000000007': 'cuisine',
  '20000000-0000-0000-0000-000000000008': 'homestay',
  '20000000-0000-0000-0000-000000000009': 'guesthouse',
  '20000000-0000-0000-0000-000000000010': 'hostel',
  '20000000-0000-0000-0000-000000000011': 'motel',
  '20000000-0000-0000-0000-000000000012': 'apartment',
};

function normalizeCategoryLabel(value: string): string {
  return value
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\s+/g, ' ')
    .trim();
}

const NAME_TO_CODE: Record<string, string> = {
  'diem tham quan': 'attraction',
  attraction: 'attraction',
  attractions: 'attraction',
  'bao tang': 'museum',
  museum: 'museum',
  'danh lam thang canh': 'scenic',
  scenic: 'scenic',
  'scenic spot': 'scenic',
  'nha hang': 'restaurant',
  restaurant: 'restaurant',
  'ca phe': 'cafe',
  cafe: 'cafe',
  coffee: 'cafe',
  'am thuc': 'cuisine',
  cuisine: 'cuisine',
  'local cuisine': 'cuisine',
  'khach san': 'hotel',
  hotel: 'hotel',
  homestay: 'homestay',
  'home stay': 'homestay',
  'nha nghi': 'guesthouse',
  guesthouse: 'guesthouse',
  'guest house': 'guesthouse',
  hostel: 'hostel',
  'nha nghi binh dan': 'motel',
  motel: 'motel',
  'can ho': 'apartment',
  apartment: 'apartment',
};

export function getGroupSpec(groupKey: NearbyGroupKey): CategoryGroupSpec {
  return NEARBY_GROUP_SPECS.find(spec => spec.key === groupKey) ?? NEARBY_GROUP_SPECS[0];
}

export function resolveCategoryCode(
  category: Record<string, unknown> | undefined,
  place?: Record<string, unknown>,
): string | null {
  if (category) {
    const rawCode = typeof category.code === 'string' ? category.code.trim().toLowerCase() : '';
    if (rawCode && CODE_TO_GROUP.has(rawCode)) return rawCode;

    const catId = String(category.category_id ?? category.id ?? '').trim().toLowerCase();
    if (catId && LEGACY_UUID_TO_CODE[catId]) return LEGACY_UUID_TO_CODE[catId];

    for (const key of ['name_vi', 'name', 'name_en'] as const) {
      const val = category[key];
      if (typeof val === 'string' && val.trim()) {
        const mapped = NAME_TO_CODE[normalizeCategoryLabel(val)];
        if (mapped) return mapped;
      }
    }
  }

  if (place) {
    const rawPlaceCatCode = typeof place.category_code === 'string' ? place.category_code.trim().toLowerCase() : '';
    if (rawPlaceCatCode && CODE_TO_GROUP.has(rawPlaceCatCode)) return rawPlaceCatCode;

    const catIds = Array.isArray(place.category_ids)
      ? place.category_ids.map(id => String(id).trim().toLowerCase())
      : place.category_id
        ? [String(place.category_id).trim().toLowerCase()]
        : [];
    for (const cid of catIds) {
      if (LEGACY_UUID_TO_CODE[cid]) return LEGACY_UUID_TO_CODE[cid];
    }

    if (typeof place.category_name === 'string' && place.category_name.trim()) {
      const mapped = NAME_TO_CODE[normalizeCategoryLabel(place.category_name)];
      if (mapped) return mapped;
    }
  }

  return null;
}

export function groupForCategoryCode(code: string | null | undefined): NearbyGroupKey | null {
  if (!code) return null;
  return CODE_TO_GROUP.get(code.trim().toLowerCase()) ?? null;
}

export function resolveNearbyGroup(
  place: Record<string, unknown>,
  categoriesById: Map<string, Record<string, unknown>>,
): NearbyGroupKey | null {
  const catIds = Array.isArray(place.category_ids)
    ? place.category_ids.map(String)
    : place.category_id
      ? [String(place.category_id)]
      : [];

  for (const cid of catIds) {
    const cat = categoriesById.get(cid);
    const code = resolveCategoryCode(cat, undefined);
    const group = groupForCategoryCode(code);
    if (group) return group;
  }

  return groupForCategoryCode(resolveCategoryCode(undefined, place));
}

export function formatPriceUnitLabel(unit: string | null | undefined, locale: 'vi' | 'en'): string {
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
      return '';
  }
}
