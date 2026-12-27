"""Fast Geofabrik OpenStreetMap PBF extractor + Wikidata/Wikimedia Commons 1-to-1 enricher.

Extracts balanced travel POIs (Nhà hàng, Cà phê, Danh lam thắng cảnh, Bảo tàng, Ẩm thực)
across Hà Nội, Thành phố Hồ Chí Minh, Đà Nẵng, and France (Île-de-France / Paris),
preserving exact 1-to-1 name, coordinates, category, price (null if unavailable), and
Wikimedia Commons photo (null if unavailable).

Usage:
  python backend/infra/osm_importer.py extract-multi
  python backend/infra/osm_importer.py import --gateway http://127.0.0.1:58080 --input backend/infra/.local/osm-import/places-200.json
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
from html import unescape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
from itertools import islice
import json
import math
import os
from pathlib import Path
import re
import sys
import time
from typing import Any
from urllib.parse import parse_qs, quote, urlparse
import uuid

try:
    import osmium
except ImportError:  # Allow dry-run/import/unit tests without native libosmium installed
    osmium = None  # type: ignore[assignment]
from PIL import Image
import requests

ROOT = Path(__file__).resolve().parents[2]
LOCAL_DIR = ROOT / 'backend' / 'infra' / '.local' / 'osm-import'
FRONTEND_DATA_FILE = ROOT / 'frontend' / 'public' / 'data' / 'osm-places.json'
TEMPLATE_MANIFEST_FILE = ROOT / 'frontend' / 'src' / 'features' / 'trips' / 'template-stops.json'

VN_PBF_URL = 'https://download.geofabrik.de/asia/vietnam-latest.osm.pbf'
FR_PBF_URL = 'https://download.geofabrik.de/europe/france/ile-de-france-latest.osm.pbf'
USER_AGENT = 'SmartTravelVN-OSM-Importer/1.0 (UIT Graduation Project; educational open-data ingestion)'
HTTP_TIMEOUT = 25
OSM_NAMESPACE = uuid.UUID('8f14e45f-ceea-467a-9b90-8c3b2c6f7d22')
MAX_OPENING_HOURS_SHIFTS = 28

CATEGORY_CODES: dict[str, str] = {
    'Điểm tham quan': 'attraction',
    'Danh lam thắng cảnh': 'scenic',
    'Bảo tàng': 'museum',
    'Nhà hàng': 'restaurant',
    'Cà phê': 'cafe',
    'Ẩm thực': 'cuisine',
    'Khách sạn': 'hotel',
    'Homestay': 'homestay',
    'Nhà nghỉ': 'guesthouse',
    'Hostel': 'hostel',
    'Nhà nghỉ bình dân': 'motel',
    'Căn hộ': 'apartment',
}

ACCOMMODATION_CATEGORIES: set[str] = {
    'Khách sạn',
    'Homestay',
    'Nhà nghỉ',
    'Hostel',
    'Nhà nghỉ bình dân',
    'Căn hộ',
}

PLAY_FOOD_CATEGORIES: set[str] = {
    'Điểm tham quan',
    'Danh lam thắng cảnh',
    'Bảo tàng',
    'Nhà hàng',
    'Cà phê',
    'Ẩm thực',
}

# Target quota per region (accommodation buckets are additive on top of region limit)
TARGET_QUOTAS: dict[str, int] = {
    'Nhà hàng': 10,
    'Cà phê': 10,
    'Danh lam thắng cảnh': 15,
    'Bảo tàng': 8,
    'Ẩm thực': 7,
}

ACCOMMODATION_QUOTAS: dict[str, int] = {
    'Khách sạn': 4,
    'Homestay': 2,
    'Nhà nghỉ': 2,
    'Hostel': 1,
    'Nhà nghỉ bình dân': 1,
    'Căn hộ': 1,
}

TEMPLATE_REGION_KEYS: set[str] = {'ninh-binh', 'hue', 'hoi-an', 'da-lat'}

REGION_CONFIGS: list[dict[str, Any]] = [
    {
        'key': 'ha-noi',
        'province': 'Hà Nội',
        'country': 'Việt Nam',
        'pbf_key': 'vietnam',
        'center': (21.0285, 105.8542),
        'radius_km': 20.0,
        'limit': 50,
    },
    {
        'key': 'ho-chi-minh',
        'province': 'Thành phố Hồ Chí Minh',
        'country': 'Việt Nam',
        'pbf_key': 'vietnam',
        'center': (10.7769, 106.7009),
        'radius_km': 20.0,
        'limit': 50,
    },
    {
        'key': 'da-nang',
        'province': 'Đà Nẵng',
        'country': 'Việt Nam',
        'pbf_key': 'vietnam',
        'center': (16.0544, 108.2022),
        'radius_km': 18.0,
        'limit': 50,
    },
    {
        'key': 'ninh-binh',
        'province': 'Ninh Bình',
        'country': 'Việt Nam',
        'pbf_key': 'vietnam',
        'center': (20.2506, 105.9745),
        'radius_km': 25.0,
        'limit': 30,
    },
    {
        'key': 'hue',
        'province': 'Huế',
        'aliases': ['Thừa Thiên Huế'],
        'country': 'Việt Nam',
        'pbf_key': 'vietnam',
        'center': (16.4637, 107.5909),
        'radius_km': 20.0,
        'limit': 30,
    },
    {
        'key': 'hoi-an',
        'province': 'Đà Nẵng',
        'aliases': ['Quảng Nam'],
        'country': 'Việt Nam',
        'pbf_key': 'vietnam',
        'center': (15.8801, 108.3380),
        'radius_km': 15.0,
        'limit': 25,
    },
    {
        'key': 'da-lat',
        'province': 'Lâm Đồng',
        'country': 'Việt Nam',
        'pbf_key': 'vietnam',
        'center': (11.9404, 108.4583),
        'radius_km': 25.0,
        'limit': 30,
    },
    {
        'key': 'france',
        'province': 'Paris',
        'country': 'Pháp',
        'pbf_key': 'france',
        'center': (48.8566, 2.3522),
        'radius_km': 25.0,
        'limit': 50,
    },
]


def safe_osmium_path(path: Path) -> str:
    """Return an ASCII-safe path for libosmium C++ fopen on Windows paths containing Unicode."""
    try:
        rel = os.path.relpath(path, Path.cwd())
        if rel.isascii():
            return rel
    except ValueError:
        pass
    if os.name == 'nt':
        import ctypes
        buf = ctypes.create_unicode_buffer(1024)
        if ctypes.windll.kernel32.GetShortPathNameW(str(path.resolve()), buf, len(buf)):
            return buf.value
    return str(path)


def normalize_text(value: str) -> str:
    import unicodedata
    text = unicodedata.normalize('NFD', value.lower())
    text = ''.join(ch for ch in text if unicodedata.category(ch) != 'Mn')
    return re.sub(r'\s+', ' ', text.replace('đ', 'd')).strip()


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def strip_html(value: str) -> str:
    cleaned = re.sub(r'<[^>]+>', ' ', unescape(value))
    return re.sub(r'\s+', ' ', cleaned).strip()


def parse_osm_price(tags: dict[str, str], country: str) -> tuple[int | None, int | None, int | None]:
    """Return (price, price_min, price_max) in VND only when explicitly verifiable; else (None, None, None)."""
    charge = (tags.get('charge') or '').strip()
    fee = (tags.get('fee') or '').strip().lower()

    if charge and country == 'Việt Nam':
        lower = charge.lower()
        if not re.search(r'(\$|usd|eur|€)', lower):
            has_vnd = bool(re.search(r'(vnd|₫|đ|dong)\b', lower)) or re.fullmatch(r'[\d.,\s-]+', charge)
            if has_vnd:
                nums = []
                for raw in re.findall(r'\d+(?:[.,]\d{3})*', charge):
                    digits = re.sub(r'[.,]', '', raw)
                    if digits.isdigit():
                        val = int(digits)
                        if val == 0 or (1000 <= val <= 50_000_000):
                            nums.append(val)
                if nums:
                    lo, hi = min(nums), max(nums)
                    return lo, lo, hi if hi > lo else None

    if fee == 'no':
        return 0, 0, None

    return None, None, None


def infer_price_unit(category_name: str | None, price: int | float | None) -> str | None:
    if price is None:
        return None
    if category_name in ACCOMMODATION_CATEGORIES:
        return 'PER_NIGHT'
    if category_name in PLAY_FOOD_CATEGORIES:
        return 'PER_PERSON'
    return None


def load_template_stops(manifest_path: Path = TEMPLATE_MANIFEST_FILE) -> list[dict[str, Any]]:
    if not manifest_path.is_file():
        return []
    templates = json.loads(manifest_path.read_text(encoding='utf-8'))
    stops: list[dict[str, Any]] = []
    for tpl in templates:
        for day in tpl.get('days', []):
            for stop in day.get('stops', []):
                stops.append({**stop, 'template_id': tpl.get('id'), 'day_no': day.get('day_no')})
    return stops


def load_existing_places(path: Path = FRONTEND_DATA_FILE) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    raw = json.loads(path.read_text(encoding='utf-8'))
    if isinstance(raw, list):
        return raw
    if isinstance(raw, dict) and isinstance(raw.get('items'), list):
        return raw['items']
    return []


def matches_template_stop(
    name_vi: str,
    name_en: str | None,
    latitude: float,
    longitude: float,
    stop: dict[str, Any],
    max_km: float = 0.30,
) -> bool:
    stop_names = {normalize_text(str(stop.get(k) or '')) for k in ('name_vi', 'name_en') if stop.get(k)}
    cand_names = {normalize_text(name_vi)}
    if name_en:
        cand_names.add(normalize_text(name_en))
    if not (stop_names & cand_names):
        return False
    return haversine_km(latitude, longitude, float(stop['latitude']), float(stop['longitude'])) <= max_km


_WEEKDAY_MAP: dict[str, int] = {
    'su': 0, 'mo': 1, 'tu': 2, 'we': 3, 'th': 4, 'fr': 5, 'sa': 6,
}


def _expand_days(day_expr: str) -> list[int] | None:
    expr = day_expr.strip().lower()
    if not expr:
        return list(range(7))
    days: list[int] = []
    for part in expr.split(','):
        token = part.strip()
        if '-' in token:
            bounds = token.split('-', 1)
            if len(bounds) != 2:
                return None
            a = _WEEKDAY_MAP.get(bounds[0].strip())
            b = _WEEKDAY_MAP.get(bounds[1].strip())
            if a is None or b is None:
                return None
            if a <= b:
                days.extend(range(a, b + 1))
            else:
                days.extend(range(a, 7))
                days.extend(range(0, b + 1))
        else:
            d = _WEEKDAY_MAP.get(token)
            if d is None:
                return None
            days.append(d)
    return list(dict.fromkeys(days)) if days else None


def _normalize_hhmm(hour: int, minute: int, is_close: bool) -> tuple[str, bool] | None:
    if minute < 0 or minute > 59:
        return None
    if hour == 24 and minute == 0:
        if is_close:
            return '23:59', True
        return '00:00', False
    if 0 <= hour <= 23:
        return f'{hour:02d}:{minute:02d}', False
    return None


def parse_opening_hours(raw: str | None) -> list[dict[str, Any]]:
    if not raw:
        return []
    text = raw.strip()
    if not text:
        return []
    if text == '24/7':
        return [{'weekday': d, 'open': '00:00', 'close': '23:59', 'overnight': False} for d in range(7)]

    shifts_by_day: dict[int, list[tuple[str, str, bool]]] = {d: [] for d in range(7)}
    rules = [r.strip() for r in text.split(';') if r.strip()]
    matched_any = False

    for rule in rules:
        # Match optional day selector followed by off/closed OR one or more time ranges
        rule_match = re.fullmatch(
            r'(?:((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*[-,]\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))*)\s+)?(.+)',
            rule,
            re.I,
        )
        if not rule_match:
            continue
        day_expr = rule_match.group(1) or ''
        body = rule_match.group(2).strip()
        target_days = _expand_days(day_expr)
        if not target_days:
            continue

        if re.fullmatch(r'(?:off|closed)', body, re.I):
            for d in target_days:
                shifts_by_day[d] = []
            matched_any = True
            continue

        if re.fullmatch(r'24/7|open', body, re.I):
            for d in target_days:
                shifts_by_day[d] = [('00:00', '23:59', False)]
            matched_any = True
            continue

        ranges: list[tuple[str, str, bool]] = []
        valid_body = True
        for seg in body.split(','):
            seg_clean = seg.strip()
            tm = re.fullmatch(r'(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})', seg_clean)
            if not tm:
                valid_body = False
                break
            oh, om = int(tm.group(1)), int(tm.group(2))
            ch, cm = int(tm.group(3)), int(tm.group(4))
            open_norm = _normalize_hhmm(oh, om, is_close=False)
            close_norm = _normalize_hhmm(ch, cm, is_close=True)
            if not open_norm or not close_norm:
                valid_body = False
                break
            open_t, _ = open_norm
            close_t, clamped_24 = close_norm
            if open_t == close_t:
                continue
            overnight = False if clamped_24 else (close_t < open_t)
            ranges.append((open_t, close_t, overnight))
        if not valid_body or not ranges:
            continue
        for d in target_days:
            shifts_by_day[d] = list(ranges)
        matched_any = True

    if not matched_any:
        return []

    out: list[dict[str, Any]] = []
    seen_keys: set[tuple[int, str]] = set()
    for d in range(7):
        for open_t, close_t, overnight in sorted(shifts_by_day[d]):
            if (d, open_t) in seen_keys:
                continue
            seen_keys.add((d, open_t))
            out.append({'weekday': d, 'open': open_t, 'close': close_t, 'overnight': overnight})
            if len(out) >= MAX_OPENING_HOURS_SHIFTS:
                return out
    return out


def build_address(tags: dict[str, str]) -> str | None:
    if tags.get('addr:full'):
        return tags['addr:full'].strip()
    street_part = ' '.join(p for p in [tags.get('addr:housenumber'), tags.get('addr:street')] if p)
    parts = [
        street_part,
        tags.get('addr:subdistrict') or tags.get('addr:quarter') or tags.get('addr:ward'),
        tags.get('addr:district'),
        tags.get('addr:city') or tags.get('addr:province'),
    ]
    joined = ', '.join(p.strip() for p in parts if p and p.strip())
    return joined or None


def classify_poi(tags: dict[str, str]) -> str | None:
    if tags.get('office') or tags.get('industrial') or tags.get('warehouse'):
        return None
    amenity = tags.get('amenity', '')
    tourism = tags.get('tourism', '')
    historic = tags.get('historic', '')
    natural = tags.get('natural', '')
    leisure = tags.get('leisure', '')
    shop = tags.get('shop', '')
    railway = tags.get('railway', '')

    if tourism == 'hotel':
        return 'Khách sạn'
    if tourism == 'hostel':
        return 'Hostel'
    if tourism == 'motel':
        return 'Nhà nghỉ bình dân'
    if tourism == 'apartment':
        return 'Căn hộ'
    if tourism == 'guest_house' or tags.get('accommodation') == 'homestay':
        hint = normalize_text(
            f"{tags.get('name:vi', '')} {tags.get('name', '')} {tags.get('description', '')} {tags.get('guest_house', '')} {tags.get('accommodation', '')}"
        )
        return 'Homestay' if 'homestay' in hint or 'home stay' in hint else 'Nhà nghỉ'
    if tourism in ('museum', 'gallery'):
        return 'Bảo tàng'
    if amenity == 'cafe':
        return 'Cà phê'
    if amenity in ('food_court', 'marketplace', 'ice_cream') or shop in ('bakery', 'pastry', 'confectionery'):
        return 'Ẩm thực'
    if amenity == 'restaurant':
        return 'Nhà hàng'
    if natural in ('beach', 'bay', 'cape', 'waterfall', 'peak', 'cave_entrance', 'water'):
        return 'Danh lam thắng cảnh'
    if historic in ('monument', 'memorial', 'castle', 'ruins', 'archaeological_site', 'heritage', 'bridge'):
        return 'Danh lam thắng cảnh'
    if amenity == 'ferry_terminal' or railway == 'station':
        return 'Điểm tham quan'
    if tourism in ('attraction', 'viewpoint', 'theme_park', 'zoo', 'aquarium'):
        return 'Danh lam thắng cảnh'
    if leisure == 'garden':
        return 'Danh lam thắng cảnh'
    if leisure in ('nature_reserve', 'park') and (tags.get('wikidata') or tags.get('wikipedia')):
        return 'Danh lam thắng cảnh'
    if amenity == 'place_of_worship' and (tags.get('wikidata') or tags.get('tourism') or tags.get('historic')):
        return 'Danh lam thắng cảnh'
    return None


@dataclass
class RawOsmCandidate:
    external_id: str
    osm_type: str
    osm_id: int
    name_vi: str
    name_en: str | None
    category_name: str
    latitude: float
    longitude: float
    address: str | None
    province: str
    country: str
    price: int | None
    price_min: int | None
    price_max: int | None
    opening_hours: list[dict[str, Any]]
    wikidata_qid: str | None
    wikipedia_ref: str | None
    commons_tag: str | None
    osm_description: str | None


def download_geofabrik(pbf_url: str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 1_000_000:
        print(f'Using cached Geofabrik PBF: {dest.name} ({dest.stat().st_size / (1024*1024):.1f} MB)', flush=True)
        return dest
    print(f'Downloading {pbf_url} ...', flush=True)
    part = dest.with_suffix('.osm.pbf.part')
    with requests.get(pbf_url, stream=True, timeout=60, headers={'User-Agent': USER_AGENT}) as resp:
        resp.raise_for_status()
        total = int(resp.headers.get('Content-Length') or 0)
        downloaded = 0
        last_report = 0
        with part.open('wb') as fh:
            for chunk in resp.iter_content(chunk_size=1024 * 512):
                if chunk:
                    fh.write(chunk)
                    downloaded += len(chunk)
                    if total and downloaded - last_report >= 40 * 1024 * 1024:
                        last_report = downloaded
                        print(f'  downloaded {downloaded / (1024*1024):.1f} / {total / (1024*1024):.1f} MB', flush=True)
    part.replace(dest)
    print(f'Saved Geofabrik PBF: {dest.name}', flush=True)
    return dest


def _sample_way_refs(refs: list[int], max_nodes: int = 64) -> list[int]:
    """Return node refs distributed evenly across the whole way instead of truncating the head."""
    if len(refs) > 1 and refs[0] == refs[-1]:
        refs = refs[:-1]
    if len(refs) <= max_nodes:
        return refs
    step = (len(refs) - 1) / (max_nodes - 1)
    return [refs[round(i * step)] for i in range(max_nodes)]


def extract_region_candidates(
    pbf_path: Path,
    regions: list[dict[str, Any]],
    pinned_external_ids: set[str] | None = None,
    template_stops: list[dict[str, Any]] | None = None,
) -> dict[str, list[RawOsmCandidate]]:
    """Two-pass ultra-fast FileProcessor extraction (Nodes direct + Way centroids via IdFilter)."""
    if osmium is None:
        raise RuntimeError('osmium package is required for extract_region_candidates')
    safe_path = safe_osmium_path(pbf_path)
    key_filter = osmium.filter.KeyFilter('amenity', 'tourism', 'historic', 'natural', 'leisure', 'shop', 'railway')

    pinned_ext = pinned_external_ids or set()
    tpl_stops = template_stops or []
    node_records: list[tuple[int, dict[str, str], float, float]] = []
    way_records: list[tuple[int, dict[str, str], list[int]]] = []
    needed_node_ids: set[int] = set()

    print(f'Scanning {pbf_path.name} with KeyFilter ...', flush=True)
    for obj in osmium.FileProcessor(safe_path).with_filter(key_filter):
        if obj.is_node():
            if not obj.location.valid():
                continue
            tags = {t.k: t.v for t in obj.tags}
            if classify_poi(tags) and (tags.get('name:vi') or tags.get('name')):
                node_records.append((obj.id, tags, obj.location.lat, obj.location.lon))
        elif obj.is_way():
            tags = {t.k: t.v for t in obj.tags}
            if classify_poi(tags) and (tags.get('name:vi') or tags.get('name')) and len(obj.nodes) > 0:
                refs = _sample_way_refs([n.ref for n in obj.nodes])
                way_records.append((obj.id, tags, refs))
                needed_node_ids.update(refs)

    # Pass 2: resolve node coordinates ONLY for matched ways (fast IdFilter)
    way_node_coords: dict[int, tuple[float, float]] = {}
    if needed_node_ids:
        print(f'Resolving {len(needed_node_ids)} boundary nodes for {len(way_records)} matched ways ...', flush=True)
        for obj in osmium.FileProcessor(safe_path).with_filter(osmium.filter.IdFilter(needed_node_ids)):
            if obj.is_node() and obj.location.valid():
                way_node_coords[obj.id] = (obj.location.lat, obj.location.lon)

    all_items: list[tuple[str, int, dict[str, str], float, float]] = [
        ('node', oid, tags, lat, lon) for oid, tags, lat, lon in node_records
    ]
    for wid, tags, refs in way_records:
        pts = [way_node_coords[r] for r in refs if r in way_node_coords]
        if pts:
            all_items.append(('way', wid, tags, sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)))

    def dedup_priority(item: tuple[str, int, dict[str, str], float, float]) -> tuple[int, int]:
        osm_type, oid, tags, lat, lon = item
        ext_id = f'osm:{osm_type}:{oid}'
        if ext_id in pinned_ext:
            return (0, 0 if osm_type == 'node' else 1)
        if tpl_stops:
            name = (tags.get('name:vi') or tags.get('name') or '').strip()
            name_en = (tags.get('name:en') or '').strip() or None
            if any(matches_template_stop(name, name_en, lat, lon, stop, max_km=0.30) for stop in tpl_stops):
                return (1, 0 if osm_type == 'node' else 1)
        return (2, 0 if osm_type == 'node' else 1)

    all_items.sort(key=dedup_priority)

    by_region: dict[str, list[RawOsmCandidate]] = {r['key']: [] for r in regions}
    seen_per_region: dict[str, dict[str, list[tuple[float, float]]]] = {r['key']: {} for r in regions}

    for osm_type, oid, tags, lat, lon in all_items:
        name = (tags.get('name:vi') or tags.get('name') or '').strip()
        if len(name) < 2:
            continue
        norm_name = normalize_text(name)
        if re.search(r'\b(cong ty|tnhh|kho hang|chi nhanh|van phong|tru so)\b', norm_name):
            continue
        category = classify_poi(tags)
        if not category:
            continue

        # Assign to closest matching region within radius_km
        matched_region: dict[str, Any] | None = None
        best_dist = 1e9
        for reg in regions:
            clat, clon = reg['center']
            dist = haversine_km(lat, lon, clat, clon)
            if dist <= reg['radius_km'] and dist < best_dist:
                best_dist = dist
                matched_region = reg
        if not matched_region:
            continue

        reg_key = matched_region['key']
        prior = seen_per_region[reg_key].get(norm_name, [])
        if any(haversine_km(lat, lon, plat, plon) <= 0.8 for plat, plon in prior):
            continue
        prior.append((lat, lon))
        seen_per_region[reg_key][norm_name] = prior

        name_en = (tags.get('name:en') or '').strip() or None
        if name_en and name_en == name:
            name_en = None
        price, price_min, price_max = parse_osm_price(tags, matched_region['country'])
        wikidata = (tags.get('wikidata') or '').strip()
        if wikidata and not re.fullmatch(r'Q\d+', wikidata):
            wikidata = ''
        commons = (tags.get('wikimedia_commons') or '').strip() or None
        wikipedia = (tags.get('wikipedia') or '').strip() or None

        by_region[reg_key].append(
            RawOsmCandidate(
                external_id=f'osm:{osm_type}:{oid}',
                osm_type=osm_type,
                osm_id=oid,
                name_vi=name,
                name_en=name_en,
                category_name=category,
                latitude=round(lat, 6),
                longitude=round(lon, 6),
                address=build_address(tags),
                province=matched_region['province'],
                country=matched_region['country'],
                price=price,
                price_min=price_min,
                price_max=price_max,
                opening_hours=parse_opening_hours(tags.get('opening_hours')),
                wikidata_qid=wikidata or None,
                wikipedia_ref=wikipedia,
                commons_tag=commons,
                osm_description=(tags.get('description:vi') or tags.get('description') or '').strip() or None,
            )
        )
    return by_region


def scale_target_quotas(limit: int) -> dict[str, int]:
    """Scale TARGET_QUOTAS proportionally to limit / 50 while guaranteeing >= 1 per category when limit >= 5."""
    if limit <= 0:
        return {cat: 0 for cat in TARGET_QUOTAS}
    base_total = sum(TARGET_QUOTAS.values())
    if limit >= base_total:
        return dict(TARGET_QUOTAS)
    min_floor = 1 if limit >= len(TARGET_QUOTAS) else 0
    scale = limit / base_total
    scaled = {cat: max(min_floor, round(quota * scale)) for cat, quota in TARGET_QUOTAS.items()}
    cats_desc = sorted(TARGET_QUOTAS.keys(), key=lambda c: scaled[c], reverse=True)
    while sum(scaled.values()) > limit:
        reduced = False
        for cat in cats_desc:
            if scaled[cat] > min_floor:
                scaled[cat] -= 1
                reduced = True
                if sum(scaled.values()) <= limit:
                    break
        if not reduced:
            break
    return scaled


def select_balanced_region_places(
    candidates: list[RawOsmCandidate],
    limit: int = 50,
    pinned_external_ids: set[str] | None = None,
    pinned_place_ids: set[str] | None = None,
    template_stops: list[dict[str, Any]] | None = None,
) -> list[RawOsmCandidate]:
    """Select balanced places per region while additively keeping pinned existing,
    pinned template stops, and accommodation quotas without dropping them via [:limit]."""
    pinned_ext = pinned_external_ids or set()
    pinned_pid = pinned_place_ids or set()
    tpl_stops = template_stops or []
    effective_quotas = scale_target_quotas(limit)

    def richness_key(c: RawOsmCandidate) -> tuple[int, int, int, int, str]:
        has_media_ref = 0 if (c.wikidata_qid or c.wikipedia_ref or (c.commons_tag and c.commons_tag.startswith('File:'))) else 1
        has_price = 0 if c.price is not None else 1
        has_addr = 0 if c.address else 1
        has_hours = 0 if c.opening_hours else 1
        return (has_media_ref, has_price, has_addr, has_hours, c.name_vi)

    by_cat: dict[str, list[RawOsmCandidate]] = {cat: [] for cat in TARGET_QUOTAS}
    by_accom: dict[str, list[RawOsmCandidate]] = {cat: [] for cat in ACCOMMODATION_QUOTAS}
    for c in candidates:
        if c.category_name in by_cat:
            by_cat[c.category_name].append(c)
        elif c.category_name in by_accom:
            by_accom[c.category_name].append(c)
    for cat in by_cat:
        by_cat[cat].sort(key=richness_key)
    for cat in by_accom:
        by_accom[cat].sort(key=richness_key)

    selected: list[RawOsmCandidate] = []
    selected_ids: set[str] = set()

    def add_unique(item: RawOsmCandidate) -> None:
        if item.external_id not in selected_ids:
            selected.append(item)
            selected_ids.add(item.external_id)

    # Phase 1: fill scaled base non-accommodation category quotas up to limit
    for cat, quota in effective_quotas.items():
        if quota <= 0:
            continue
        pool = by_cat[cat]
        with_ref = [c for c in pool if c.wikidata_qid or c.wikipedia_ref or (c.commons_tag and c.commons_tag.startswith('File:'))]
        without_ref = [c for c in pool if c not in with_ref]
        target_rich = min(len(with_ref), max(1, round(quota * 0.7)))
        picks = with_ref[:target_rich] + without_ref[:max(0, quota - target_rich)]
        if len(picks) < quota:
            rest = [c for c in pool if c not in picks]
            picks.extend(rest[:quota - len(picks)])
        for item in picks[:quota]:
            if len(selected) >= limit:
                break
            add_unique(item)

    # Phase 2: top up base non-accommodation pool if under limit
    if len(selected) < limit:
        remaining = sorted(
            [c for c in candidates if c.category_name in TARGET_QUOTAS and c.external_id not in selected_ids],
            key=richness_key,
        )
        for item in remaining:
            if len(selected) >= limit:
                break
            add_unique(item)

    # Phase 3 (additive): Accommodation quotas are never truncated by limit
    for cat, quota in ACCOMMODATION_QUOTAS.items():
        for item in by_accom[cat][:quota]:
            add_unique(item)

    # Phase 4 (additive): Pinned existing places (200 baseline)
    for c in candidates:
        place_uuid = str(uuid.uuid5(OSM_NAMESPACE, c.external_id))
        if c.external_id in pinned_ext or place_uuid in pinned_pid:
            add_unique(c)

    # Phase 5 (additive): Pinned 30 template stops (closest match within 300 m)
    for stop in tpl_stops:
        matches = [
            c for c in candidates
            if matches_template_stop(c.name_vi, c.name_en, c.latitude, c.longitude, stop, max_km=0.30)
        ]
        if matches:
            matches.sort(key=lambda c: haversine_km(c.latitude, c.longitude, float(stop['latitude']), float(stop['longitude'])))
            add_unique(matches[0])

    return selected


def merge_with_existing_records(
    new_records: list[dict[str, Any]],
    existing_records: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Merge newly extracted records with existing pinned records without losing
    absent places or overwriting non-empty opening_hours with []."""
    existing_by_pid = {str(r.get('place_id')): r for r in existing_records if r.get('place_id')}
    existing_by_ext = {str(r.get('external_id')): r for r in existing_records if r.get('external_id')}
    matched_existing_keys: set[str] = set()
    merged: list[dict[str, Any]] = []
    updated_hours_count = 0
    preserved_hours_count = 0

    for rec in new_records:
        out = dict(rec)
        if not out.get('price_unit') and 'suggested_price_unit' not in out:
            inferred = infer_price_unit(out.get('category_name'), out.get('price'))
            if inferred is not None:
                out['suggested_price_unit'] = inferred
        prev = existing_by_pid.get(str(out.get('place_id'))) or existing_by_ext.get(str(out.get('external_id')))
        if prev is not None:
            matched_existing_keys.add(str(prev.get('place_id') or prev.get('external_id')))
            prev_hours = prev.get('opening_hours') or []
            new_hours = out.get('opening_hours') or []
            if prev_hours and not new_hours:
                out['opening_hours'] = prev_hours
                preserved_hours_count += 1
            elif new_hours and new_hours != prev_hours:
                updated_hours_count += 1
            prev_img = prev.get('image') if isinstance(prev.get('image'), dict) else {}
            prev_cld = prev.get('cloudinary_url') or prev_img.get('cloudinary_url')
            prev_img_url = prev.get('image_url') or prev_img.get('image_url')
            if prev_cld:
                if isinstance(out.get('image'), dict):
                    out['image'] = {**out['image'], 'cloudinary_url': out['image'].get('cloudinary_url') or prev_cld}
                elif prev_img:
                    out['image'] = dict(prev_img)
                else:
                    out['image'] = {'cloudinary_url': prev_cld}
                if not out.get('cloudinary_url'):
                    out['cloudinary_url'] = prev_cld
                if not out.get('image_url'):
                    out['image_url'] = prev_cld
            elif not out.get('image') and prev_img:
                out['image'] = dict(prev_img)
            if not out.get('image_url') and prev_img_url:
                out['image_url'] = prev_img_url
        merged.append(out)

    retained_missing: list[str] = []
    for prev in existing_records:
        key = str(prev.get('place_id') or prev.get('external_id'))
        if key not in matched_existing_keys:
            copy = dict(prev)
            if not copy.get('price_unit') and 'suggested_price_unit' not in copy:
                inferred = infer_price_unit(copy.get('category_name'), copy.get('price'))
                if inferred is not None:
                    copy['suggested_price_unit'] = inferred
            merged.append(copy)
            retained_missing.append(str(prev.get('external_id') or prev.get('place_id') or prev.get('name')))

    report = {
        'total_merged': len(merged),
        'existing_total': len(existing_records),
        'existing_retained_missing_from_pbf': len(retained_missing),
        'retained_missing_ids': retained_missing,
        'preserved_opening_hours_count': preserved_hours_count,
        'updated_opening_hours_count': updated_hours_count,
    }
    return merged, report


def build_import_report(
    records: list[dict[str, Any]],
    existing_places: list[dict[str, Any]],
    template_stops: list[dict[str, Any]],
) -> dict[str, Any]:
    existing_by_ext = {str(e.get('external_id')): e for e in existing_places if e.get('external_id')}
    existing_by_pid = {str(e.get('place_id')): e for e in existing_places if e.get('place_id')}
    accommodation_counts: dict[str, int] = {}
    region_counts: dict[str, int] = {}
    updated_hours_count = 0
    matched_existing_keys: set[str] = set()

    for rec in records:
        cat = str(rec.get('category_name') or '')
        if cat in ACCOMMODATION_CATEGORIES:
            accommodation_counts[cat] = accommodation_counts.get(cat, 0) + 1
        prov = str(rec.get('province') or '')
        if prov:
            region_counts[prov] = region_counts.get(prov, 0) + 1

        prev = existing_by_ext.get(str(rec.get('external_id'))) or existing_by_pid.get(str(rec.get('place_id')))
        if prev is None:
            prev = next(
                (
                    ep for ep in existing_places
                    if normalize_text(str(ep.get('name', ''))) == normalize_text(str(rec.get('name', '')))
                    and isinstance(ep.get('latitude'), (int, float))
                    and isinstance(rec.get('latitude'), (int, float))
                    and isinstance(rec.get('longitude'), (int, float))
                    and haversine_km(float(rec['latitude']), float(rec['longitude']), float(ep['latitude']), float(ep['longitude'])) < 0.25
                ),
                None,
            )
        if prev is not None:
            prev_key = str(
                prev.get('place_id')
                or prev.get('external_id')
                or f"{normalize_text(str(prev.get('name', '')))}:{prev.get('latitude')}:{prev.get('longitude')}"
            )
            matched_existing_keys.add(prev_key)
            prev_hours = prev.get('opening_hours') or []
            new_hours = rec.get('opening_hours') or []
            if new_hours and new_hours != prev_hours:
                updated_hours_count += 1

    matched_existing = min(len(matched_existing_keys), len(existing_places))

    matched_templates = 0
    missing_templates: list[str] = []
    for stop in template_stops:
        hit = any(
            matches_template_stop(
                str(r.get('name_vi') or r.get('name') or ''),
                r.get('name_en'),
                float(r['latitude']),
                float(r['longitude']),
                stop,
                max_km=0.30,
            )
            for r in records
            if isinstance(r.get('latitude'), (int, float)) and isinstance(r.get('longitude'), (int, float))
        )
        if hit:
            matched_templates += 1
        else:
            missing_templates.append(str(stop.get('id') or stop.get('name_vi')))

    return {
        'dry_run': True,
        'total_records': len(records),
        'existing_total': len(existing_places),
        'existing_retained': matched_existing,
        'accommodation_counts': accommodation_counts,
        'accommodation_total': sum(accommodation_counts.values()),
        'region_counts': region_counts,
        'template_stops_matched': matched_templates,
        'template_stops_total': len(template_stops),
        'template_stops_missing': missing_templates,
        'updated_opening_hours_count': updated_hours_count,
        'priced_with_unit_count': sum(1 for r in records if r.get('price') is not None and r.get('price_unit')),
        'suggested_price_unit_count': sum(
            1 for r in records if r.get('price') is not None and not r.get('price_unit') and r.get('suggested_price_unit')
        ),
    }


def resolve_wikipedia_qids(session: requests.Session, refs: list[str]) -> dict[str, str]:
    by_lang: dict[str, list[tuple[str, str]]] = {}
    for ref in refs:
        if ':' not in ref:
            continue
        lang, title = ref.split(':', 1)
        lang, title = lang.strip().lower(), title.strip()
        if lang in ('vi', 'en', 'fr') and title:
            by_lang.setdefault(lang, []).append((ref, title))

    resolved: dict[str, str] = {}
    for lang, pairs in by_lang.items():
        for i in range(0, len(pairs), 40):
            batch = pairs[i:i + 40]
            try:
                resp = session.get(
                    f'https://{lang}.wikipedia.org/w/api.php',
                    params={'action': 'query', 'prop': 'pageprops', 'ppprop': 'wikibase_item',
                            'titles': '|'.join(t for _, t in batch), 'redirects': 1, 'format': 'json'},
                    timeout=HTTP_TIMEOUT,
                )
                resp.raise_for_status()
                data = resp.json().get('query', {})
                norm_map = {n['from']: n['to'] for n in data.get('normalized', [])}
                redir_map = {r['from']: r['to'] for r in data.get('redirects', [])}
                title_to_qid: dict[str, str] = {}
                for page in data.get('pages', {}).values():
                    qid = page.get('pageprops', {}).get('wikibase_item')
                    if qid and page.get('title'):
                        title_to_qid[page['title']] = qid
                for orig_ref, title in batch:
                    t = redir_map.get(norm_map.get(title, title), norm_map.get(title, title))
                    if t in title_to_qid:
                        resolved[orig_ref] = title_to_qid[t]
            except Exception:
                continue
    return resolved


def fetch_wikidata_entities(session: requests.Session, qids: list[str]) -> dict[str, dict[str, Any]]:
    entities: dict[str, dict[str, Any]] = {}
    unique_qids = sorted(set(qids))
    for i in range(0, len(unique_qids), 45):
        batch = unique_qids[i:i + 45]
        try:
            resp = session.get(
                'https://www.wikidata.org/w/api.php',
                params={'action': 'wbgetentities', 'ids': '|'.join(batch),
                        'props': 'claims|descriptions|labels', 'languages': 'vi|en|fr', 'format': 'json'},
                timeout=HTTP_TIMEOUT,
            )
            resp.raise_for_status()
            entities.update(resp.json().get('entities', {}))
        except Exception:
            continue
    return entities


def fetch_commons_metadata(session: requests.Session, filenames: list[str]) -> dict[str, dict[str, Any]]:
    results: dict[str, dict[str, Any]] = {}
    unique = sorted(set(filenames))
    for i in range(0, len(unique), 30):
        batch = unique[i:i + 30]
        titles = '|'.join(f'File:{fn}' if not fn.startswith('File:') else fn for fn in batch)
        try:
            resp = session.get(
                'https://commons.wikimedia.org/w/api.php',
                params={'action': 'query', 'titles': titles, 'prop': 'imageinfo',
                        'iiprop': 'url|mime|size|extmetadata', 'iiurlwidth': 960, 'format': 'json'},
                timeout=HTTP_TIMEOUT,
            )
            resp.raise_for_status()
            query = resp.json().get('query', {})
            norm = {n['from']: n['to'] for n in query.get('normalized', [])}
            pages_by_title = {
                page['title']: page['imageinfo'][0]
                for page in query.get('pages', {}).values()
                if page.get('title') and page.get('imageinfo')
            }
            for fn in batch:
                key = f'File:{fn}' if not fn.startswith('File:') else fn
                info = pages_by_title.get(norm.get(key, key))
                if info:
                    results[fn] = info
        except Exception:
            continue
    return results


def download_and_verify_image(session: requests.Session, url: str, dest: Path) -> Path | None:
    if dest.exists() and dest.stat().st_size > 1000:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        resp = session.get(url, timeout=HTTP_TIMEOUT)
        resp.raise_for_status()
        with Image.open(io.BytesIO(resp.content)) as img:
            if img.width < 300 or img.height < 180:
                return None
            out = io.BytesIO()
            img.convert('RGB').save(out, format='JPEG', quality=84)
            data = out.getvalue()
        if len(data) > 9 * 1024 * 1024:
            return None
        dest.write_bytes(data)
        return dest
    except Exception:
        return None


def enrich_places(pois: list[RawOsmCandidate], download_images: bool, images_dir: Path) -> list[dict[str, Any]]:
    session = requests.Session()
    session.headers.update({'User-Agent': USER_AGENT})

    wiki_refs = [p.wikipedia_ref for p in pois if not p.wikidata_qid and p.wikipedia_ref]
    wiki_qid_map = resolve_wikipedia_qids(session, wiki_refs)
    for p in pois:
        if not p.wikidata_qid and p.wikipedia_ref and p.wikipedia_ref in wiki_qid_map:
            p.wikidata_qid = wiki_qid_map[p.wikipedia_ref]

    wd_entities = fetch_wikidata_entities(session, [p.wikidata_qid for p in pois if p.wikidata_qid])

    poi_file_map: dict[str, str] = {}
    poi_desc_map: dict[str, str] = {}
    for p in pois:
        if p.commons_tag and p.commons_tag.startswith('File:'):
            poi_file_map[p.external_id] = p.commons_tag[len('File:'):].strip()

        if p.wikidata_qid and p.wikidata_qid in wd_entities:
            entity = wd_entities[p.wikidata_qid]
            claims = entity.get('claims', {})
            coord_ok = True
            p625 = claims.get('P625', [])
            if p625:
                val = p625[0].get('mainsnak', {}).get('datavalue', {}).get('value', {})
                wlat, wlon = val.get('latitude'), val.get('longitude')
                if isinstance(wlat, (int, float)) and isinstance(wlon, (int, float)):
                    if haversine_km(p.latitude, p.longitude, float(wlat), float(wlon)) > 3.0:
                        coord_ok = False
            if coord_ok:
                if p.external_id not in poi_file_map:
                    p18 = claims.get('P18', [])
                    if p18:
                        img_name = p18[0].get('mainsnak', {}).get('datavalue', {}).get('value')
                        if isinstance(img_name, str) and img_name.strip():
                            poi_file_map[p.external_id] = img_name.strip()
                descs = entity.get('descriptions', {})
                vi_desc = descs.get('vi', {}).get('value')
                en_desc = descs.get('en', {}).get('value')
                if isinstance(vi_desc, str) and vi_desc.strip():
                    poi_desc_map[p.external_id] = vi_desc.strip()
                elif isinstance(en_desc, str) and en_desc.strip() and not p.osm_description:
                    poi_desc_map[p.external_id] = en_desc.strip()

    commons_info = fetch_commons_metadata(session, list(poi_file_map.values()))

    records: list[dict[str, Any]] = []
    for p in pois:
        image_meta: dict[str, Any] | None = None
        fname = poi_file_map.get(p.external_id)
        if fname and fname in commons_info:
            info = commons_info[fname]
            mime = str(info.get('mime', ''))
            width = int(info.get('width') or 0)
            height = int(info.get('height') or 0)
            img_url = info.get('thumburl') or info.get('url')
            if mime in ('image/jpeg', 'image/png', 'image/webp') and width >= 300 and height >= 180 and img_url:
                ext = info.get('extmetadata', {})
                license_name = strip_html(str(ext.get('LicenseShortName', {}).get('value', ''))) or None
                artist = strip_html(str(ext.get('Artist', {}).get('value', ''))) or None
                local_file: str | None = None
                if download_images:
                    safe_name = re.sub(r'[^a-zA-Z0-9_-]', '_', p.external_id) + '.jpg'
                    saved = download_and_verify_image(session, str(img_url), images_dir / safe_name)
                    if saved:
                        local_file = str(saved)
                image_meta = {
                    'commons_file': fname,
                    'commons_url': f'https://commons.wikimedia.org/wiki/File:{quote(fname.replace(" ", "_"))}',
                    'image_url': str(img_url),
                    'mime': mime,
                    'width': width,
                    'height': height,
                    'license': license_name,
                    'author': artist,
                    'local_jpeg': local_file,
                }

        place_uuid = str(uuid.uuid5(OSM_NAMESPACE, p.external_id))
        records.append({
            'place_id': place_uuid,
            'external_id': p.external_id,
            'name': p.name_vi,
            'name_vi': p.name_vi,
            'name_en': p.name_en,
            'category_name': p.category_name,
            'province': p.province,
            'country': p.country,
            'address': p.address,
            'latitude': p.latitude,
            'longitude': p.longitude,
            'description': p.osm_description or poi_desc_map.get(p.external_id),
            'price': p.price,
            'price_min': p.price_min,
            'price_max': p.price_max,
            'price_unit': None,
            'suggested_price_unit': infer_price_unit(p.category_name, p.price),
            'currency': 'VND',
            'opening_hours': p.opening_hours,
            'wikidata_qid': p.wikidata_qid,
            'image_url': image_meta['image_url'] if image_meta else None,
            'image': image_meta,
            'media_keys': [],
            'source': 'geofabrik-osm',
        })
    return records


def write_place_bundles(records: list[dict[str, Any]], out_path: Path, frontend_path: Path = FRONTEND_DATA_FILE) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding='utf-8')

    frontend_records = []
    for r in records:
        copy = {k: v for k, v in r.items() if k != 'image'}
        if isinstance(r.get('image'), dict) and r['image']:
            copy['image_author'] = r['image'].get('author')
            copy['image_license'] = r['image'].get('license')
            copy['commons_url'] = r['image'].get('commons_url')
            if r['image'].get('cloudinary_url'):
                copy['cloudinary_url'] = r['image']['cloudinary_url']
        frontend_records.append(copy)
    frontend_path.parent.mkdir(parents=True, exist_ok=True)
    frontend_path.write_text(json.dumps(frontend_records, ensure_ascii=False, indent=2), encoding='utf-8')


def cmd_extract_multi(args: argparse.Namespace) -> int:
    vn_pbf = download_geofabrik(VN_PBF_URL, LOCAL_DIR / 'vietnam-latest.osm.pbf')
    fr_pbf = download_geofabrik(FR_PBF_URL, LOCAL_DIR / 'ile-de-france-latest.osm.pbf')

    existing_file = Path(getattr(args, 'existing_file', '') or FRONTEND_DATA_FILE)
    frontend_out = Path(getattr(args, 'frontend_output', '') or FRONTEND_DATA_FILE)
    dry_run = bool(getattr(args, 'dry_run', False))
    existing_records = load_existing_places(existing_file)
    pinned_ext = {str(r['external_id']) for r in existing_records if r.get('external_id')}
    pinned_pid = {str(r['place_id']) for r in existing_records if r.get('place_id')}
    template_stops = load_template_stops(TEMPLATE_MANIFEST_FILE)

    vn_regions = [r for r in REGION_CONFIGS if r['pbf_key'] == 'vietnam']
    fr_regions = [r for r in REGION_CONFIGS if r['pbf_key'] == 'france']

    vn_candidates = extract_region_candidates(vn_pbf, vn_regions, pinned_external_ids=pinned_ext, template_stops=template_stops)
    fr_candidates = extract_region_candidates(fr_pbf, fr_regions, pinned_external_ids=pinned_ext, template_stops=template_stops)
    all_by_region = {**vn_candidates, **fr_candidates}

    selected_all: list[RawOsmCandidate] = []
    for reg in REGION_CONFIGS:
        pool = all_by_region[reg['key']]
        picked = select_balanced_region_places(
            pool,
            limit=reg['limit'],
            pinned_external_ids=pinned_ext,
            pinned_place_ids=pinned_pid,
            template_stops=template_stops,
        )
        selected_all.extend(picked)
        cat_counts: dict[str, int] = {}
        for item in picked:
            cat_counts[item.category_name] = cat_counts.get(item.category_name, 0) + 1
        print(f"Region {reg['province']} ({reg['country']}): {len(picked)} selected -> {cat_counts}", flush=True)

    print(f'Enriching {len(selected_all)} places via Wikidata + Wikimedia Commons ...', flush=True)
    records = enrich_places(selected_all, download_images=not args.skip_image_download, images_dir=LOCAL_DIR / 'images')
    merged_records, merge_report = merge_with_existing_records(records, existing_records)

    out_path = Path(args.output)
    if dry_run:
        if out_path.resolve() != FRONTEND_DATA_FILE.resolve():
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(merged_records, ensure_ascii=False, indent=2), encoding='utf-8')
        report = {**build_import_report(merged_records, existing_records, template_stops), 'merge_report': merge_report}
        report_path = getattr(args, 'report', '')
        report_json = json.dumps(report, ensure_ascii=False, indent=2)
        if report_path:
            Path(report_path).parent.mkdir(parents=True, exist_ok=True)
            Path(report_path).write_text(report_json, encoding='utf-8')
        print(report_json, flush=True)
        return 0

    write_place_bundles(merged_records, out_path, frontend_out)

    with_img = sum(1 for r in merged_records if r['image_url'])
    with_price = sum(1 for r in merged_records if r['price'] is not None)
    print(
        f'Done! {len(merged_records)} places saved to {out_path} & {frontend_out} '
        f'(with image: {with_img}, with explicit price: {with_price}, '
        f'existing_total: {merge_report["existing_total"]}, '
        f'retained_missing_from_pbf: {merge_report["existing_retained_missing_from_pbf"]})',
        flush=True,
    )
    return 0


def gw_call(session: requests.Session, gateway: str, service: str, path: str, method: str = 'GET',
            body: Any = None, token: str | None = None, version: int | None = None) -> tuple[int, Any]:
    headers: dict[str, str] = {'Accept': 'application/json'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    if version is not None:
        headers['If-Match'] = f'"{version}"'
    if method == 'POST':
        headers['Idempotency-Key'] = str(uuid.uuid4())
    url = f'{gateway.rstrip("/")}/api/{service}/api/v1{path}'
    resp = session.request(method, url, json=body, headers=headers, timeout=HTTP_TIMEOUT)
    try:
        payload = resp.json() if resp.content else None
    except Exception:
        payload = resp.text
    return resp.status_code, payload


def read_all(session: requests.Session, gateway: str, service: str, path: str, token: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        sep = '&' if '?' in path else '?'
        suffix = f'{sep}limit=100' + (f'&cursor={quote(cursor)}' if cursor else '')
        status, data = gw_call(session, gateway, service, path + suffix, token=token)
        if status != 200:
            raise RuntimeError(f'GET {service}{path} failed: HTTP {status}')
        items.extend(data.get('items', []))
        cursor = data.get('next_cursor')
        if not cursor:
            break
    return items


LEGACY_DEMO_PLACE_NAMES = {
    normalize_text(n) for n in (
        'Hồ Hoàn Kiếm', 'Văn Miếu Quốc Tử Giám', 'Bảo tàng Dân tộc học Việt Nam',
        'Chợ Đồng Xuân', 'Phố ẩm thực Tống Duy Tân', 'Dinh Độc Lập',
        'Bảo tàng Chứng tích Chiến tranh', 'Chợ Bến Thành', 'Phố đi bộ Nguyễn Huệ',
        'Bến Bạch Đằng', 'Bãi biển Mỹ Khê', 'Danh thắng Ngũ Hành Sơn', 'Cầu Rồng',
        'Chợ Hàn', 'Bảo tàng Điêu khắc Chăm Đà Nẵng', 'Phố cổ Hội An', 'Đại Nội Huế',
        'Chùa Thiên Mụ', 'Chợ Đông Ba', 'Làng hương Thủy Xuân', 'Hồ Xuân Hương',
        'Thác Datanla', 'Đồi chè Cầu Đất', 'Vườn hoa thành phố Đà Lạt', 'Vịnh Hạ Long',
        'Bảo tàng Quảng Ninh', 'Bãi biển Bãi Cháy', 'Làng chài Cửa Vạn', 'Nhà thờ Lớn Hà Nội',
    )
}


def admin_login(session: requests.Session, gateway: str, admin_email: str, admin_password: str) -> str:
    email = admin_email or os.environ.get('SMARTTRAVEL_ADMIN_EMAIL', '')
    password = admin_password or os.environ.get('SMARTTRAVEL_ADMIN_PASSWORD', '')
    if not email or not password:
        raise SystemExit(
            'Admin credentials required via --admin-email / --admin-password or '
            'SMARTTRAVEL_ADMIN_EMAIL / SMARTTRAVEL_ADMIN_PASSWORD env vars.'
        )
    status, auth = gw_call(session, gateway, 'identity', '/auth/login', 'POST', {'email': email, 'password': password})
    if status != 200 or not isinstance(auth, dict) or not auth.get('access_token'):
        raise SystemExit(f'Admin login failed: HTTP {status}')
    return auth['access_token']


def archive_legacy_demo_places(
    session: requests.Session,
    gateway: str,
    token: str,
    existing_places: list[dict[str, Any]],
) -> tuple[int, list[dict[str, Any]]]:
    archived = 0
    remaining: list[dict[str, Any]] = []
    for ep in existing_places:
        norm_name = normalize_text(str(ep.get('name', '')))
        status_val = str(ep.get('status', ''))
        is_legacy = norm_name in LEGACY_DEMO_PLACE_NAMES and not ep.get('media_keys')
        if is_legacy and status_val != 'ARCHIVED':
            pid = ep.get('place_id') or ep.get('id')
            ver = ep.get('version')
            st, _ = gw_call(session, gateway, 'catalog', f'/admin/places/{pid}', 'DELETE', token=token, version=ver)
            if st in (200, 204):
                archived += 1
                continue
        if status_val != 'ARCHIVED':
            remaining.append(ep)
    return archived, remaining


def load_dotenv_defaults(env_path: Path = ROOT / '.env') -> None:
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding='utf-8').splitlines():
        line = raw_line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, val = line.split('=', 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
            val = val[1:-1]
        if key and not os.environ.get(key):
            os.environ[key] = val


def cloudinary_signed_upload(
    session: requests.Session,
    file_path: Path,
    cloud_name: str,
    api_key: str,
    api_secret: str,
    folder: str,
    public_id: str,
) -> str:
    timestamp = str(int(time.time()))
    params = {'folder': folder, 'public_id': public_id, 'timestamp': timestamp}
    to_sign = '&'.join(f'{k}={params[k]}' for k in sorted(params)) + api_secret
    signature = hashlib.sha1(to_sign.encode('utf-8')).hexdigest()

    url = f'https://api.cloudinary.com/v1_1/{quote(cloud_name, safe="")}/image/upload'
    with file_path.open('rb') as handle:
        resp = session.post(
            url,
            data={**params, 'api_key': api_key, 'signature': signature},
            files={'file': (file_path.name, handle, 'image/jpeg')},
            timeout=HTTP_TIMEOUT,
        )
    if resp.status_code != 200:
        raise RuntimeError(f'Cloudinary upload HTTP {resp.status_code} for {public_id}')
    payload = resp.json()
    secure_url = payload.get('secure_url')
    if not isinstance(secure_url, str) or not secure_url.startswith(('https://', 'http://')):
        raise RuntimeError(f'Cloudinary response missing secure_url for {public_id}')
    return secure_url


def cmd_upload_cloudinary(args: argparse.Namespace) -> int:
    input_path = Path(args.input)
    if not input_path.is_file():
        raise SystemExit(f'Input JSON not found: {input_path}. Run "extract-multi" first.')

    cloud_name = args.cloud_name or os.environ.get('CLOUDINARY_CLOUD_NAME', '').strip()
    api_key = args.api_key or os.environ.get('CLOUDINARY_API_KEY', '').strip()
    api_secret = args.api_secret or os.environ.get('CLOUDINARY_API_SECRET', '').strip()
    folder = (args.folder or os.environ.get('CLOUDINARY_FOLDER', '') or 'smarttravel').strip().strip('/') + '/places'
    if not (cloud_name and api_key and api_secret):
        raise SystemExit(
            'Cloudinary credentials required: set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, '
            'and CLOUDINARY_API_SECRET in .env or environment variables.'
        )

    records: list[dict[str, Any]] = json.loads(input_path.read_text(encoding='utf-8'))
    session = requests.Session()
    uploaded, reused, missing_photo = 0, 0, 0

    for idx, rec in enumerate(records, start=1):
        img = rec.get('image')
        if not isinstance(img, dict) or not img.get('local_jpeg') or not Path(img['local_jpeg']).is_file():
            missing_photo += 1
            continue
        if img.get('cloudinary_url') and not args.force:
            rec['image_url'] = img['cloudinary_url']
            reused += 1
            continue
        secure_url = cloudinary_signed_upload(
            session=session,
            file_path=Path(img['local_jpeg']),
            cloud_name=cloud_name,
            api_key=api_key,
            api_secret=api_secret,
            folder=folder,
            public_id=f"osm_{rec['place_id']}",
        )
        img['cloudinary_url'] = secure_url
        rec['image_url'] = secure_url
        uploaded += 1
        if uploaded % 10 == 0:
            print(f'Cloudinary upload progress: {uploaded} uploaded (record {idx}/{len(records)})', flush=True)

    write_place_bundles(records, input_path, FRONTEND_DATA_FILE)
    print(
        f'Cloudinary upload finished: uploaded={uploaded}, reused={reused}, '
        f'without_image={missing_photo}, updated={input_path} & {FRONTEND_DATA_FILE}',
        flush=True,
    )
    return 0


def cmd_archive_legacy_demo(args: argparse.Namespace) -> int:
    session = requests.Session()
    token = admin_login(session, args.gateway, args.admin_email, args.admin_password)
    existing_places = read_all(session, args.gateway, 'catalog', '/admin/places', token)
    archived, remaining = archive_legacy_demo_places(session, args.gateway, token, existing_places)
    print(f'Archived legacy demo places: archived={archived}, remaining_active={len(remaining)}', flush=True)
    return 0


LEGACY_PROVINCE_CODE_MAP: dict[str, str] = {
    'HN': '01',
    'DNG': '48',
    'HCM': '79',
}

OFFICIAL_PROVINCE_CODES: dict[str, str] = {
    'ha noi': '01',
    'hanoi': '01',
    'hn': '01',
    'hue': '46',
    'thua thien hue': '46',
    'da nang': '48',
    'danang': '48',
    'dng': '48',
    'quang nam': '48',
    'ninh binh': '37',
    'lam dong': '68',
    'thanh pho ho chi minh': '79',
    'tp ho chi minh': '79',
    'tp hcm': '79',
    'ho chi minh': '79',
    'ho chi minh city': '79',
    'hcm': '79',
    'sai gon': '79',
    'can tho': '92',
    'an giang': '89',
}


def resolve_province_id(
    geos: list[dict[str, Any]],
    country_id: str | None,
    province_name: str,
    province_code: str | None = None,
    province_aliases: list[str] | None = None,
) -> str | None:
    """Resolve an existing PROVINCE by code first, then normalized name/alias. Never creates one."""
    candidates = [
        g for g in geos
        if g.get('level') == 'PROVINCE'
        and (not country_id or not g.get('parent_id') or str(g.get('parent_id')) == str(country_id))
    ]
    norm_prov = normalize_text(province_name)
    raw_code = (province_code or '').strip().upper() or OFFICIAL_PROVINCE_CODES.get(norm_prov, '')
    target_code = LEGACY_PROVINCE_CODE_MAP.get(raw_code, raw_code)

    if target_code:
        for g in candidates:
            gcode = str(g.get('code') or '').strip().upper()
            mapped = LEGACY_PROVINCE_CODE_MAP.get(gcode, gcode)
            if mapped and mapped == target_code:
                gid = g.get('geographic_unit_id') or g.get('id')
                return str(gid) if gid else None

    lookup_names = {norm_prov}
    for alias in province_aliases or []:
        if alias:
            lookup_names.add(normalize_text(str(alias)))
    lookup_names.discard('')

    for g in candidates:
        g_names = {
            normalize_text(str(g.get(k) or ''))
            for k in ('name', 'name_vi', 'name_en')
        }
        for alias in g.get('aliases') or []:
            if alias:
                g_names.add(normalize_text(str(alias)))
        g_names.discard('')
        if lookup_names & g_names:
            gid = g.get('geographic_unit_id') or g.get('id')
            return str(gid) if gid else None
    return None


THU_DUC_LEGACY_AREAS: tuple[str, ...] = ('Thủ Đức', 'Quận 2', 'Quận 9')


def filter_candidates_by_ward_scope(
    candidates: list[dict[str, Any]],
    allowed_ward_codes: set[str] | None = None,
    allowed_ward_names: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Filter OSM candidates strictly by ward codes/names (e.g. Thủ Đức incl. old Q2/Q9 + Dĩ An, P5-1).

    Never uses circular radius so neighboring districts (Bình Thạnh, Thuận An, Biên Hòa) are excluded.
    """
    norm_codes = {c.strip() for c in (allowed_ward_codes or set()) if c and c.strip()}
    norm_names = {normalize_text(n) for n in (allowed_ward_names or set()) if n and n.strip()}
    if not norm_codes and not norm_names:
        return []
    out: list[dict[str, Any]] = []
    for cand in candidates:
        code = str(cand.get('ward_code') or '').strip()
        ward_name = normalize_text(str(cand.get('ward_name') or ''))
        if (code and code in norm_codes) or (ward_name and ward_name in norm_names):
            out.append(cand)
    return out


def classify_import_match(
    rec: dict[str, Any],
    source: str,
    source_ref_map: dict[tuple[str, str], str],
    existing_places: list[dict[str, Any]],
    manual_radius_km: float = 0.25,
) -> tuple[str, dict[str, Any] | None]:
    """Match strictly by (source, external_id) first; never auto-merge same-name branches (P5-02/P5-03)."""
    ext_id = str(rec.get('external_id') or '').strip()
    by_id = {str(ep.get('place_id')): ep for ep in existing_places if ep.get('place_id')}
    if ext_id and (source, ext_id) in source_ref_map:
        pid = source_ref_map[(source, ext_id)]
        if pid in by_id:
            return 'matched_source_ref', by_id[pid]

    norm_name = normalize_text(str(rec.get('name') or ''))
    lat = rec.get('latitude')
    lon = rec.get('longitude')
    if norm_name and isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
        for ep in existing_places:
            if normalize_text(str(ep.get('name') or '')) != norm_name:
                continue
            ep_lat = ep.get('latitude')
            ep_lon = ep.get('longitude')
            if isinstance(ep_lat, (int, float)) and isinstance(ep_lon, (int, float)):
                if haversine_km(float(lat), float(lon), float(ep_lat), float(ep_lon)) < manual_radius_km:
                    return 'manual_review', ep
    return 'create', None


def build_safe_patch(existing_place: dict[str, Any], incoming_rec: dict[str, Any]) -> dict[str, Any]:
    """Only fill missing fields; never overwrite approved non-empty values with empty/null/inferred data (P5-04)."""
    patch: dict[str, Any] = {}
    new_hours = incoming_rec.get('opening_hours') or []
    existing_hours = existing_place.get('opening_hours') or []
    if new_hours and not existing_hours:
        patch['opening_hours'] = new_hours
    if incoming_rec.get('description') and not str(existing_place.get('description') or '').strip():
        patch['description'] = incoming_rec['description']
    if incoming_rec.get('name_en') and not str(existing_place.get('name_en') or '').strip():
        patch['name_en'] = incoming_rec['name_en']
    if incoming_rec.get('address') and not str(existing_place.get('address') or '').strip():
        patch['address'] = incoming_rec['address']

    existing_price_status = str(existing_place.get('price_status') or 'UNKNOWN').upper()
    if existing_price_status == 'UNKNOWN':
        if incoming_rec.get('price_unit') and not existing_place.get('price_unit'):
            patch['price_unit'] = incoming_rec['price_unit']
        effective_min = existing_place.get('price_min') if existing_place.get('price_min') is not None else existing_place.get('price')
        if (
            incoming_rec.get('price_max') is not None
            and existing_place.get('price_max') is None
            and (effective_min is None or incoming_rec['price_max'] >= effective_min)
        ):
            patch['price_max'] = incoming_rec['price_max']
    return patch


def cmd_backfill_refs(args: argparse.Namespace, session: requests.Session | None = None) -> int:
    """Match existing Catalog places against baseline osm-places.json (exact name + <=0.15km) and register source refs (P5-3)."""
    input_path = Path(args.input)
    if not input_path.is_file():
        raise SystemExit(f'Input JSON not found: {input_path}')
    baseline = load_existing_places(input_path)
    source = getattr(args, 'source', 'geofabrik-osm') or 'geofabrik-osm'
    batch_id = getattr(args, 'batch_id', 'backfill-osm') or 'backfill-osm'
    dry_run = bool(getattr(args, 'dry_run', False))

    if session is None:
        session = requests.Session()
    token = admin_login(session, args.gateway, args.admin_email, args.admin_password)
    existing_places = [ep for ep in read_all(session, args.gateway, 'catalog', '/admin/places', token) if ep.get('status') != 'ARCHIVED']

    mappings: list[dict[str, Any]] = []
    unmatched: list[dict[str, Any]] = []
    for rec in baseline:
        ext_id = str(rec.get('external_id') or '').strip()
        if not ext_id:
            continue
        norm_name = normalize_text(str(rec.get('name') or rec.get('name_vi') or ''))
        lat = rec.get('latitude')
        lon = rec.get('longitude')
        hits = []
        if norm_name and isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
            for ep in existing_places:
                if normalize_text(str(ep.get('name') or '')) != norm_name:
                    continue
                ep_lat = ep.get('latitude')
                ep_lon = ep.get('longitude')
                if isinstance(ep_lat, (int, float)) and isinstance(ep_lon, (int, float)):
                    dist = haversine_km(float(lat), float(lon), float(ep_lat), float(ep_lon))
                    if dist <= 0.15:
                        hits.append((dist, ep))
        if len(hits) == 1:
            _, ep = hits[0]
            mappings.append({'source': source, 'external_id': ext_id, 'place_id': ep['place_id'], 'name': ep.get('name'), 'batch_id': batch_id})
        else:
            unmatched.append({'external_id': ext_id, 'name': rec.get('name') or rec.get('name_vi'), 'candidate_count': len(hits)})

    applied = 0
    failed = 0
    if not dry_run:
        for item in mappings:
            st, _ = gw_call(
                session, args.gateway, 'catalog', '/admin/place-source-refs', 'POST',
                {'source': item['source'], 'external_id': item['external_id'], 'place_id': item['place_id'], 'batch_id': item['batch_id']},
                token=token,
            )
            if st in (200, 201):
                applied += 1
            else:
                failed += 1

    report = {'source': source, 'batch_id': batch_id, 'dry_run': dry_run, 'matched': len(mappings), 'applied': applied, 'failed': failed, 'unmatched': len(unmatched), 'mappings': mappings, 'unmatched_items': unmatched}
    report_path = getattr(args, 'report', '')
    if report_path:
        Path(report_path).parent.mkdir(parents=True, exist_ok=True)
        Path(report_path).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'matched': len(mappings), 'applied': applied, 'failed': failed, 'unmatched': len(unmatched), 'dry_run': dry_run}), flush=True)
    return 1 if failed else 0


def cmd_import(args: argparse.Namespace, session: requests.Session | None = None) -> int:
    input_path = Path(args.input)
    if not input_path.is_file():
        raise SystemExit(f'Input JSON not found: {input_path}. Run "extract-multi" first.')
    records: list[dict[str, Any]] = json.loads(input_path.read_text(encoding='utf-8'))
    for rec in records:
        if not rec.get('price_unit') and 'suggested_price_unit' not in rec:
            inferred = infer_price_unit(rec.get('category_name'), rec.get('price'))
            if inferred is not None:
                rec['suggested_price_unit'] = inferred

    if getattr(args, 'dry_run', False):
        existing_file = Path(getattr(args, 'existing_file', '') or FRONTEND_DATA_FILE)
        existing_places = load_existing_places(existing_file)
        template_stops = load_template_stops(TEMPLATE_MANIFEST_FILE)
        report = build_import_report(records, existing_places, template_stops)
        report_json = json.dumps(report, ensure_ascii=False, indent=2)
        report_path = getattr(args, 'report', '')
        if report_path:
            Path(report_path).parent.mkdir(parents=True, exist_ok=True)
            Path(report_path).write_text(report_json, encoding='utf-8')
        print(report_json, flush=True)
        return 0

    source = getattr(args, 'source', 'geofabrik-osm') or 'geofabrik-osm'
    batch_id = getattr(args, 'batch_id', '') or f'osm-{int(time.time())}'
    backup_dir = Path(getattr(args, 'backup_dir', '') or (ROOT / 'backend' / 'infra' / '.local' / 'osm-backups'))
    verify_public = bool(getattr(args, 'verify_public', False))

    if session is None:
        session = requests.Session()
    token = admin_login(session, args.gateway, args.admin_email, args.admin_password)

    cats: dict[str, str] = {}
    cats_by_code: dict[str, str] = {}
    for c in read_all(session, args.gateway, 'catalog', '/admin/categories', token):
        cid = c.get('category_id') or c.get('id')
        if not cid:
            continue
        if c.get('code'):
            cats_by_code[str(c['code']).strip().lower()] = cid
        for cname in (c.get('name'), c.get('name_vi')):
            if cname:
                cats[normalize_text(str(cname))] = cid
    for cat_name, cat_code in CATEGORY_CODES.items():
        if cat_code in cats_by_code:
            cats[normalize_text(cat_name)] = cats_by_code[cat_code]
            continue
        if normalize_text(cat_name) not in cats:
            st, created = gw_call(
                session, args.gateway, 'catalog', '/admin/categories', 'POST',
                {'name': cat_name, 'code': cat_code, 'active': True}, token=token,
            )
            if st in (200, 201) and isinstance(created, dict):
                cid = created.get('category_id') or created.get('id')
                if cid:
                    cats[normalize_text(cat_name)] = cid
                    cats_by_code[cat_code] = cid

    geos = read_all(session, args.gateway, 'catalog', '/admin/geographic-units', token)
    country_by_name = {normalize_text(str(g.get('name', ''))): (g.get('geographic_unit_id') or g.get('id')) for g in geos if g.get('level') == 'COUNTRY'}

    existing_places = read_all(session, args.gateway, 'catalog', '/admin/places', token)
    if args.replace_legacy_demo:
        archived_legacy, existing_places = archive_legacy_demo_places(session, args.gateway, token, existing_places)
        print(f'Archived legacy demo places before import: {archived_legacy}', flush=True)
    else:
        existing_places = [ep for ep in existing_places if ep.get('status') != 'ARCHIVED']

    source_ref_map: dict[tuple[str, str], str] = {}
    for ref in read_all(session, args.gateway, 'catalog', f'/admin/place-source-refs?source={quote(source, safe="")}', token):
        if ref.get('source') and ref.get('external_id') and ref.get('place_id'):
            source_ref_map[(str(ref['source']), str(ref['external_id']))] = str(ref['place_id'])

    created_count, skipped_count, published_existing, updated_existing, patch_failed_count, failed_count, media_uploaded, media_approved, media_pending, verified_public = 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
    pending_review: list[dict[str, Any]] = []
    backup_records: list[dict[str, Any]] = []
    scanner_unavailable = False

    def authed_call(service: str, path: str, method: str = 'GET', body: Any = None, version: int | None = None) -> tuple[int, Any]:
        nonlocal token
        st, resp_data = gw_call(session, args.gateway, service, path, method, body, token=token, version=version)
        if st == 401:
            token = admin_login(session, args.gateway, args.admin_email, args.admin_password)
            st, resp_data = gw_call(session, args.gateway, service, path, method, body, token=token, version=version)
        return st, resp_data

    for rec in records:
        country_name = rec.get('country') or 'Việt Nam'
        country_id = country_by_name.get(normalize_text(country_name))
        if not country_id:
            st, created_country = authed_call(
                'catalog', '/admin/geographic-units', 'POST',
                {'name': country_name, 'level': 'COUNTRY', 'parent_id': None, 'aliases': []},
            )
            if st in (200, 201):
                country_id = created_country.get('geographic_unit_id') or created_country.get('id')
                country_by_name[normalize_text(country_name)] = country_id

        prov_name = rec.get('province') or country_name
        if prov_name == country_name:
            geo_id = country_id
        else:
            geo_id = resolve_province_id(
                geos,
                country_id,
                prov_name,
                province_code=rec.get('province_code'),
                province_aliases=rec.get('province_aliases'),
            )
            if not geo_id:
                failed_count += 1
                print(
                    f'ERROR unresolved province (refusing to auto-create): '
                    f'place={rec.get("name")} province={prov_name!r} code={rec.get("province_code")!r}',
                    flush=True,
                )
                continue

        match_kind, matched_place = classify_import_match(rec, source, source_ref_map, existing_places)
        if match_kind == 'manual_review' and matched_place is not None:
            pending_review.append({
                'external_id': rec.get('external_id'),
                'name': rec.get('name'),
                'candidate_place_id': matched_place.get('place_id'),
                'candidate_name': matched_place.get('name'),
                'reason': 'SAME_NAME_NEARBY_WITHOUT_SOURCE_REF',
            })
            skipped_count += 1
            continue

        if match_kind == 'matched_source_ref' and matched_place is not None:
            dup = matched_place
            patch_existing = build_safe_patch(dup, rec)
            ver = dup['version']
            if patch_existing:
                backup_records.append(dict(dup))
                p_st, patched = authed_call('catalog', f"/admin/places/{dup['place_id']}", 'PATCH', patch_existing, version=ver)
                if p_st == 200 and isinstance(patched, dict):
                    dup.update(patched)
                    ver = patched['version']
                    updated_existing += 1
                else:
                    patch_failed_count += 1
                    failed_count += 1
                    print(f'PATCH failed HTTP {p_st} for {dup.get("name", dup.get("place_id"))}: {patched}', flush=True)
            if dup.get('status') != 'PUBLISHED':
                pub_st, pub_place = authed_call(
                    'catalog', f"/admin/places/{dup['place_id']}/status", 'PUT', {'status': 'PUBLISHED'}, version=ver
                )
                if pub_st == 200 and isinstance(pub_place, dict):
                    dup.update(pub_place)
                    published_existing += 1
            skipped_count += 1
            continue

        approved_media_keys: list[str] = []
        img = rec.get('image')
        if (
            not scanner_unavailable
            and not args.skip_media
            and isinstance(img, dict)
            and img.get('local_jpeg')
            and Path(img['local_jpeg']).is_file()
        ):
            img_bytes = Path(img['local_jpeg']).read_bytes()
            form_data: dict[str, str] = {}
            if img.get('author'):
                form_data['author'] = str(img['author'])
            if img.get('license'):
                form_data['license'] = str(img['license'])
            source_page = img.get('source_page_url') or img.get('commons_url')
            if source_page and str(source_page).startswith(('http://', 'https://')):
                form_data['source_page_url'] = str(source_page)
            up_resp = session.post(
                f'{args.gateway.rstrip("/")}/api/catalog/api/v1/admin/media',
                files={'file': (Path(img['local_jpeg']).name, img_bytes, 'image/jpeg')},
                data=form_data,
                headers={'Authorization': f'Bearer {token}', 'Idempotency-Key': str(uuid.uuid4())},
                timeout=HTTP_TIMEOUT,
            )
            if up_resp.status_code == 201:
                media_uploaded += 1
                media_obj = up_resp.json()
                media_id = media_obj['media_id']
                rev_st, _ = authed_call(
                    'catalog', f'/admin/media/{media_id}/review', 'POST',
                    {'action': 'APPROVE', 'reason': f"Wikimedia Commons ({img.get('license') or 'open license'})"},
                )
                if rev_st == 202:
                    media_approved += 1
                    approved_media_keys.append(media_obj['object_key'])
                else:
                    media_pending += 1
                    if rev_st == 503:
                        scanner_unavailable = True

        cat_name = rec.get('category_name', '')
        cat_code = CATEGORY_CODES.get(cat_name)
        cat_id = (cats_by_code.get(cat_code) if cat_code else None) or cats.get(normalize_text(cat_name))
        place_body: dict[str, Any] = {
            'name': rec['name'],
            'address': rec.get('address') or f"{rec['name']}, {prov_name}, {country_name}",
            'latitude': rec['latitude'],
            'longitude': rec['longitude'],
            'category_ids': [cat_id] if cat_id else [],
            'tag_ids': [],
            'amenity_ids': [],
            'geographic_unit_id': geo_id,
            'destination_ids': [],
            'price': rec.get('price'),
            'currency': 'VND',
            'opening_hours': rec.get('opening_hours') or [],
            'media_keys': approved_media_keys,
        }
        if rec.get('price_unit'):
            place_body['price_unit'] = rec['price_unit']
        if rec.get('name_en'):
            place_body['name_en'] = rec['name_en']
        if rec.get('price_max') is not None and (rec.get('price') is None or rec['price_max'] >= rec['price']):
            place_body['price_max'] = rec['price_max']
        if rec.get('description'):
            place_body['description'] = rec['description']

        st, created_place = authed_call('catalog', '/admin/places', 'POST', place_body)
        if st in (200, 201) and isinstance(created_place, dict):
            pid = created_place['place_id']
            ver = created_place['version']
            pub_st, pub_place = authed_call('catalog', f'/admin/places/{pid}/status', 'PUT', {'status': 'PUBLISHED'}, version=ver)
            if pub_st == 200 and isinstance(pub_place, dict):
                created_place = pub_place
            ext_id = str(rec.get('external_id') or '').strip()
            if ext_id:
                ref_st, _ = authed_call(
                    'catalog', '/admin/place-source-refs', 'POST',
                    {'source': source, 'external_id': ext_id, 'place_id': pid, 'batch_id': batch_id},
                )
                if ref_st in (200, 201):
                    source_ref_map[(source, ext_id)] = pid
                else:
                    failed_count += 1
            if verify_public:
                v_st, _ = gw_call(session, args.gateway, 'catalog', f'/places/{pid}', 'GET')
                if v_st == 200:
                    verified_public += 1
            created_count += 1
            existing_places.append(created_place)
        else:
            failed_count += 1
            if failed_count <= 5:
                print(f'Import failed HTTP {st} for {rec["name"]}: {created_place}', flush=True)

    if backup_records:
        backup_dir.mkdir(parents=True, exist_ok=True)
        (backup_dir / f'{batch_id}-backup.json').write_text(
            json.dumps(backup_records, ensure_ascii=False, indent=2), encoding='utf-8'
        )

    summary = {
        'batch_id': batch_id,
        'source': source,
        'created': created_count,
        'updated': updated_existing,
        'skipped': skipped_count,
        'pending_review': len(pending_review),
        'pending_review_items': pending_review,
        'patch_failed': patch_failed_count,
        'published_existing': published_existing,
        'failed': failed_count,
        'verified_public': verified_public,
        'media_uploaded': media_uploaded,
        'media_approved': media_approved,
        'media_pending_scanner': media_pending,
    }
    report_path = getattr(args, 'report', '')
    if report_path:
        Path(report_path).parent.mkdir(parents=True, exist_ok=True)
        Path(report_path).write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')

    print(
        f'Import complete: batch_id={batch_id}, created={created_count}, skipped_duplicates={skipped_count}, '
        f'pending_review={len(pending_review)}, updated_existing={updated_existing}, patch_failed={patch_failed_count}, '
        f'published_existing={published_existing}, verified_public={verified_public}, failed={failed_count}, '
        f'media_uploaded={media_uploaded}, media_approved={media_approved}, media_pending_scanner={media_pending}',
        flush=True,
    )
    return 1 if failed_count else 0


def cmd_serve_feed(args: argparse.Namespace) -> int:
    input_path = Path(args.input)
    if not input_path.is_file():
        raise SystemExit(f'Input JSON not found: {input_path}. Run "extract-multi" first.')
    records: list[dict[str, Any]] = json.loads(input_path.read_text(encoding='utf-8'))

    class FeedHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            qs = parse_qs(urlparse(self.path).query)
            offset = int(qs.get('cursor', ['0'])[0] or '0')
            page_size = 50
            slice_items = records[offset:offset + page_size]
            next_cursor = str(offset + page_size) if offset + page_size < len(records) else None
            payload = {
                'records': [
                    {
                        'external_id': r['external_id'],
                        'name': r['name'],
                        'latitude': r['latitude'],
                        'longitude': r['longitude'],
                        'address': r.get('address') or r['name'],
                        'price': r.get('price'),
                        'currency': 'VND',
                        'category_ids': ['20000000-0000-0000-0000-000000000001'],
                        'opening_hours': r.get('opening_hours') or [],
                    }
                    for r in slice_items
                ],
                'next_cursor': next_cursor,
                'checkpoint': f'geofabrik-osm-{len(records)}',
            }
            data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_: Any) -> None:
            pass

    print(f'Serving {len(records)} OSM records at http://127.0.0.1:{args.port}/records ...', flush=True)
    ThreadingHTTPServer(('127.0.0.1', args.port), FeedHandler).serve_forever()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env-file', default=str(ROOT / '.env'), help='Optional dotenv file to load missing env vars from')
    sub = parser.add_subparsers(dest='command', required=True)

    ext = sub.add_parser('extract-multi', help='Extract balanced POIs across all configured regions')
    ext.add_argument('--output', default=str(LOCAL_DIR / 'places-200.json'))
    ext.add_argument('--existing-file', default=str(FRONTEND_DATA_FILE), help='Existing baseline JSON to pin and compare against')
    ext.add_argument('--frontend-output', default=str(FRONTEND_DATA_FILE), help='Output path for frontend osm-places.json bundle')
    ext.add_argument('--dry-run', action='store_true', help='Write preview output only and skip overwriting frontend osm-places.json')
    ext.add_argument('--report', default='', help='Optional output path for extract dry-run report JSON')
    ext.add_argument('--skip-image-download', action='store_true')

    cld = sub.add_parser('upload-cloudinary', help='Upload extracted 1-to-1 place photos to Cloudinary CDN')
    cld.add_argument('--input', default=str(LOCAL_DIR / 'places-200.json'))
    cld.add_argument('--cloud-name', default='')
    cld.add_argument('--api-key', default='')
    cld.add_argument('--api-secret', default='')
    cld.add_argument('--folder', default='')
    cld.add_argument('--force', action='store_true', help='Re-upload even if cloudinary_url already exists')

    imp = sub.add_parser('import', help='Import extracted JSON places into SmartTravel Gateway')
    imp.add_argument('--gateway', default='http://127.0.0.1:58080')
    imp.add_argument('--input', default=str(LOCAL_DIR / 'places-200.json'))
    imp.add_argument('--admin-email', default='')
    imp.add_argument('--admin-password', default='')
    imp.add_argument('--replace-legacy-demo', action='store_true', help='Archive the 29 legacy seed_demo places before importing')
    imp.add_argument('--skip-media', action='store_true', help='Skip /admin/media upload (use pre-uploaded Cloudinary CDN URLs)')
    imp.add_argument('--dry-run', action='store_true', help='Emit summary report without sending any HTTP write requests')
    imp.add_argument('--existing-file', default=str(FRONTEND_DATA_FILE), help='Existing baseline JSON for dry-run comparison')
    imp.add_argument('--report', default='', help='Optional output path for JSON summary report')
    imp.add_argument('--source', default='geofabrik-osm', help='Canonical source key for place_source_refs')
    imp.add_argument('--batch-id', default='', help='Batch identifier recorded on place_source_refs and backup file')
    imp.add_argument('--backup-dir', default=str(ROOT / 'backend' / 'infra' / '.local' / 'osm-backups'), help='Directory for pre-patch JSON backups')
    imp.add_argument('--verify-public', action='store_true', help='Read back created places through public Gateway endpoint')

    bf = sub.add_parser('backfill-refs', help='Backfill place_source_refs from baseline osm-places.json')
    bf.add_argument('--gateway', default='http://127.0.0.1:58080')
    bf.add_argument('--input', default=str(FRONTEND_DATA_FILE))
    bf.add_argument('--admin-email', default='')
    bf.add_argument('--admin-password', default='')
    bf.add_argument('--source', default='geofabrik-osm')
    bf.add_argument('--batch-id', default='backfill-osm')
    bf.add_argument('--dry-run', action='store_true')
    bf.add_argument('--report', default='')

    arc = sub.add_parser('archive-legacy-demo', help='Archive the 29 legacy seed_demo places via Admin API')
    arc.add_argument('--gateway', default='http://127.0.0.1:58080')
    arc.add_argument('--admin-email', default='')
    arc.add_argument('--admin-password', default='')

    srv = sub.add_parser('serve-feed', help='Serve extracted JSON as an Ingestion Connector feed')
    srv.add_argument('--input', default=str(LOCAL_DIR / 'places-200.json'))
    srv.add_argument('--port', type=int, default=8090)

    args = parser.parse_args()
    load_dotenv_defaults(Path(args.env_file))
    if args.command == 'extract-multi':
        return cmd_extract_multi(args)
    if args.command == 'upload-cloudinary':
        return cmd_upload_cloudinary(args)
    if args.command == 'import':
        return cmd_import(args)
    if args.command == 'backfill-refs':
        return cmd_backfill_refs(args)
    if args.command == 'archive-legacy-demo':
        return cmd_archive_legacy_demo(args)
    return cmd_serve_feed(args)


if __name__ == '__main__':
    sys.exit(main())
