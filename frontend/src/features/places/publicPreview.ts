import type { Resource } from '../../shared/api';

/** Saved places stay useful for days; the UI always labels them with their date. */
export const PREVIEW_TTL = 7 * 24 * 60 * 60 * 1000;
export const PREVIEW_MAX_BYTES = 150 * 1024;
const CACHE_MAX_BYTES = 5 * 1024 * 1024;
const CACHE_MAX_KEYS = 100;
export interface PublicPreview { schemaVersion: 1; generatedAt: string; locale: string; items: Resource[] }

/** Public display fields only. Never persist the original API response. */
export function publicPlace(value: unknown): Resource | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Resource;
  const id = row.place_id ?? row.id;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(id) || typeof row.name !== 'string' || !row.name.trim()) return null;
  if (/^(integration\b|p0\d[ _-]|synthetic\b|test\b|demo\b)/i.test(row.name) || /@(\w|\.)+/.test(row.name)) return null;
  if (row.status && !['PUBLISHED', 'APPROVED', 'ACTIVE'].includes(String(row.status).toUpperCase())) return null;
  const out: Resource = { id, place_id: id, name: row.name.slice(0, 250) };
  for (const key of ['name_vi', 'name_en', 'slug', 'province', 'category_id', 'geographic_unit_id']) {
    if (typeof row[key] === 'string' && !String(row[key]).includes('@')) out[key] = String(row[key]).slice(0, 250);
  }
  for (const key of ['latitude', 'longitude']) {
    const limit = key === 'latitude' ? 90 : 180;
    if (typeof row[key] === 'number' && Number.isFinite(row[key]) && Math.abs(row[key] as number) <= limit) out[key] = row[key];
  }
  for (const key of ['thumbnail_url', 'image_url', 'primary_image_url', 'cover_image_url']) {
    if (typeof row[key] !== 'string') continue;
    try {
      const url = new URL(String(row[key]));
      if (url.protocol === 'https:' && !url.search && !url.username && !url.password &&
          ['res.cloudinary.com', 'images.unsplash.com', 'upload.wikimedia.org'].includes(url.hostname)) {
        out.thumbnail_url = url.toString();
        break;
      }
    } catch { /* Omit invalid or private media URLs. */ }
  }
  return out;
}

export function validatePreview(value: unknown, now = Date.now()): PublicPreview | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as PublicPreview;
  const age = now - Date.parse(row.generatedAt);
  if (row.schemaVersion !== 1 || !['vi', 'en'].includes(row.locale) || !Number.isFinite(age) || age < -60_000 || age > PREVIEW_TTL ||
      !Array.isArray(row.items) || !row.items.length || row.items.length > 12 || new TextEncoder().encode(JSON.stringify(value)).byteLength > PREVIEW_MAX_BYTES) return null;
  const items = row.items.map(publicPlace);
  if (items.some(item => !item) || new Set(items.map(item => item!.id)).size !== items.length) return null;
  return { schemaVersion: 1, generatedAt: row.generatedAt, locale: row.locale, items: items as Resource[] };
}

export const SNAPSHOT_MAX_BYTES = 512 * 1024;
export const SNAPSHOT_MAX_ITEMS = 500;
export interface CatalogSnapshot { schemaVersion: 1; generatedAt: string; items: Resource[]; categories: Resource[] }

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The card allowlist plus the public facts that nearby ranking needs. */
export function snapshotPlace(value: unknown): Resource | null {
  const out = publicPlace(value);
  if (!out) return null;
  const row = value as Resource;
  if (typeof row.address === 'string' && !row.address.includes('@')) out.address = row.address.slice(0, 250);
  for (const key of ['category_ids', 'destination_ids']) {
    if (Array.isArray(row[key])) out[key] = (row[key] as unknown[]).filter(id => typeof id === 'string' && UUID.test(id)).slice(0, 20);
  }
  for (const key of ['rating_avg', 'review_count', 'price_min', 'price_max']) {
    if (typeof row[key] === 'number' && Number.isFinite(row[key]) && (row[key] as number) >= 0) out[key] = row[key];
  }
  for (const key of ['price_unit', 'price_status', 'currency']) {
    if (typeof row[key] === 'string' && /^[A-Z_]{1,16}$/.test(row[key] as string)) out[key] = row[key];
  }
  return out;
}

function snapshotCategory(value: unknown): Resource | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Resource;
  const id = row.category_id ?? row.id;
  if (typeof id !== 'string' || !UUID.test(id) || typeof row.name !== 'string' || !row.name.trim() || row.active === false) return null;
  const out: Resource = { id, category_id: id, name: row.name.slice(0, 250) };
  for (const key of ['code', 'name_vi', 'name_en']) if (typeof row[key] === 'string') out[key] = String(row[key]).slice(0, 250);
  return out;
}

export function validateSnapshot(value: unknown, now = Date.now()): CatalogSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as CatalogSnapshot;
  const age = now - Date.parse(row.generatedAt);
  if (row.schemaVersion !== 1 || !Number.isFinite(age) || age < -60_000 || age > PREVIEW_TTL ||
      !Array.isArray(row.items) || !row.items.length || row.items.length > SNAPSHOT_MAX_ITEMS || !Array.isArray(row.categories)) return null;
  const items = row.items.map(snapshotPlace);
  const categories = row.categories.map(snapshotCategory);
  if (items.some(item => !item) || categories.some(item => !item) || new Set(items.map(item => item!.id)).size !== items.length) return null;
  return { schemaVersion: 1, generatedAt: row.generatedAt, items: items as Resource[], categories: categories as Resource[] };
}

export function createSnapshot(places: unknown[], categories: unknown[], now = Date.now()): CatalogSnapshot | null {
  const unique = new Map(places.map(snapshotPlace).filter(item => item !== null).map(item => [item.id, item]));
  const snapshot = validateSnapshot({
    schemaVersion: 1, generatedAt: new Date(now).toISOString(),
    items: [...unique.values()].slice(0, SNAPSHOT_MAX_ITEMS), categories: categories.map(snapshotCategory).filter(Boolean),
  }, now);
  return snapshot && new TextEncoder().encode(JSON.stringify(snapshot)).byteLength <= SNAPSHOT_MAX_BYTES ? snapshot : null;
}

/** Static file on the CDN, so it is available while the API is asleep or down. */
export async function fetchCatalogSnapshot(): Promise<CatalogSnapshot | null> {
  try {
    const response = await fetch('/data/b2/catalog-snapshot.json', { credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
    const body = await response.text();
    if (new TextEncoder().encode(body).byteLength > SNAPSHOT_MAX_BYTES) return null;
    return validateSnapshot(JSON.parse(body));
  } catch { return null; }
}

function openCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('smarttravel-public-b2-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('previews', { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Public cache blocked'));
  });
}

export async function readPublicPreview(locale: string): Promise<PublicPreview | null> {
  let db: IDBDatabase | undefined;
  try {
    db = await openCache();
    return await new Promise(resolve => {
      const request = db!.transaction('previews').objectStore('previews').get(`places:${locale}`);
      request.onsuccess = () => resolve(validatePreview(request.result?.value));
      request.onerror = () => resolve(null);
    });
  } catch { return null; }
  finally { db?.close(); }
}

export async function writePublicPreview(value: PublicPreview): Promise<void> {
  const preview = validatePreview(value);
  if (!preview) return;
  let db: IDBDatabase | undefined;
  try {
    db = await openCache();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction('previews', 'readwrite');
      const store = tx.objectStore('previews');
      const request = store.getAll();
      request.onsuccess = () => {
        const key = `places:${preview.locale}`;
        const existing = request.result.find(entry => entry.key === key);
        // A delayed tab must never replace a newer preview.
        if (existing && Date.parse(existing.value?.generatedAt) > Date.parse(preview.generatedAt)) return;
        const entries = request.result.filter(entry => entry.key !== key && validatePreview(entry.value))
          .sort((a, b) => Date.parse(b.value.generatedAt) - Date.parse(a.value.generatedAt));
        store.clear();
        let bytes = new TextEncoder().encode(JSON.stringify(preview)).byteLength;
        store.put({ key, value: preview });
        for (const entry of entries.slice(0, CACHE_MAX_KEYS - 1)) {
          bytes += new TextEncoder().encode(JSON.stringify(entry.value)).byteLength;
          if (bytes > CACHE_MAX_BYTES) break;
          store.put(entry);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch { /* Storage is optional, including private browsing and quota errors. */ }
  finally { db?.close(); }
}

export async function fetchPublicPreview(): Promise<PublicPreview | null> {
  try {
    const early = globalThis as typeof globalThis & {
      __smartTravelPreviewStartedAt?: number;
      __smartTravelPreviewResponse?: Promise<Response | null>;
    };
    const reuseEarly = early.__smartTravelPreviewResponse && Date.now() - (early.__smartTravelPreviewStartedAt ?? 0) < 30_000;
    let response: Response | null | undefined;
    if (reuseEarly) {
      try { response = (await early.__smartTravelPreviewResponse)?.clone(); }
      catch { /* A failed or consumed early response must not block a fresh read. */ }
    }
    if (!response?.ok || !response.headers.get('content-type')?.includes('application/json')) {
      response = await fetch('/data/b2/places-preview.json', { credentials: 'omit', signal: AbortSignal.timeout(4000) });
    }
    if (!response?.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
    const body = await response.text();
    if (new TextEncoder().encode(body).byteLength > PREVIEW_MAX_BYTES) return null;
    return validatePreview(JSON.parse(body));
  } catch { return null; }
}
