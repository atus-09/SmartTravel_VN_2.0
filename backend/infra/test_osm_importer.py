"""Unit tests for backend/infra/osm_importer.py (no libosmium or network required)."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch
import uuid

INFRA_DIR = Path(__file__).resolve().parent
if str(INFRA_DIR) not in sys.path:
    sys.path.insert(0, str(INFRA_DIR))

import osm_importer as imp  # noqa: E402


def _make_candidate(
    idx: int,
    category: str,
    name: str | None = None,
    lat: float = 21.0285,
    lon: float = 105.8542,
    province: str = 'Hà Nội',
    price: int | None = None,
) -> imp.RawOsmCandidate:
    ext_id = f'osm:node:{idx}'
    label = name or f'{category} #{idx}'
    return imp.RawOsmCandidate(
        external_id=ext_id,
        osm_type='node',
        osm_id=idx,
        name_vi=label,
        name_en=None,
        category_name=category,
        latitude=lat,
        longitude=lon,
        address=f'{idx} Đường Test',
        province=province,
        country='Việt Nam',
        price=price,
        price_min=price,
        price_max=None,
        opening_hours=[],
        wikidata_qid=f'Q{idx}' if idx % 2 == 0 else None,
        wikipedia_ref=None,
        commons_tag=None,
        osm_description=None,
    )


class TestOsmImporter(unittest.TestCase):
    def test_weekday_map_uses_sunday_zero(self) -> None:
        shifts = imp.parse_opening_hours('Mo off; Tu-Su 08:00-17:00')
        by_day = {row['weekday']: row for row in shifts}
        self.assertNotIn(1, by_day, 'Monday must be weekday 1 and closed')
        self.assertEqual(set(by_day.keys()), {0, 2, 3, 4, 5, 6})
        for day in (0, 2, 3, 4, 5, 6):
            self.assertEqual(by_day[day]['open'], '08:00')
            self.assertEqual(by_day[day]['close'], '17:00')
            self.assertFalse(by_day[day]['overnight'])

    def test_opening_hours_multi_shift_overnight_clamp_and_cap(self) -> None:
        multi = imp.parse_opening_hours('Mo 08:00-11:30,13:30-17:00')
        self.assertEqual(len(multi), 2)
        self.assertEqual((multi[0]['weekday'], multi[0]['open'], multi[0]['close']), (1, '08:00', '11:30'))
        self.assertEqual((multi[1]['weekday'], multi[1]['open'], multi[1]['close']), (1, '13:30', '17:00'))

        overnight = imp.parse_opening_hours('Fr-Sa 22:00-02:00')
        self.assertEqual(len(overnight), 2)
        self.assertEqual({r['weekday'] for r in overnight}, {5, 6})
        self.assertTrue(all(r['overnight'] for r in overnight))

        clamped = imp.parse_opening_hours('Su 09:00-24:00')
        self.assertEqual(clamped, [{'weekday': 0, 'open': '09:00', 'close': '23:59', 'overnight': False}])

        many = imp.parse_opening_hours('Mo-Su 06:00-08:00,09:00-11:00,12:00-14:00,15:00-17:00,18:00-20:00')
        self.assertEqual(len(many), 28)

    def test_pinned_existing_and_template_stops_not_truncated_by_limit(self) -> None:
        candidates: list[imp.RawOsmCandidate] = []
        # 200 existing pinned places
        pinned_ext: set[str] = set()
        for i in range(1, 201):
            c = _make_candidate(i, 'Nhà hàng', name=f'Existing {i}', lat=21.0 + i * 0.001, lon=105.8)
            candidates.append(c)
            pinned_ext.add(c.external_id)

        # 30 pinned template stops
        template_stops: list[dict[str, object]] = []
        for j in range(1, 31):
            cid = 1000 + j
            lat = 20.0 + j * 0.005
            lon = 105.9
            name = f'Template Stop {j}'
            candidates.append(_make_candidate(cid, 'Danh lam thắng cảnh', name=name, lat=lat, lon=lon))
            template_stops.append({
                'id': f'tpl-{j}',
                'name_vi': name,
                'name_en': name,
                'latitude': lat,
                'longitude': lon,
            })

        # Extra unpinned candidates competing for limit=25
        for k in range(2000, 2050):
            candidates.append(_make_candidate(k, 'Cà phê', name=f'Extra Cafe {k}'))

        selected = imp.select_balanced_region_places(
            candidates,
            limit=25,
            pinned_external_ids=pinned_ext,
            template_stops=template_stops,
        )
        selected_ext = {c.external_id for c in selected}
        self.assertTrue(pinned_ext.issubset(selected_ext), 'All 200 pinned existing places must survive limit')
        for stop in template_stops:
            self.assertTrue(
                any(imp.matches_template_stop(c.name_vi, c.name_en, c.latitude, c.longitude, stop) for c in selected),
                f"Template stop {stop['id']} must not be truncated",
            )

    def test_additive_accommodation_quotas_including_motel_with_per_night_unit(self) -> None:
        self.assertIn('Nhà nghỉ bình dân', imp.ACCOMMODATION_QUOTAS)
        self.assertEqual(imp.CATEGORY_CODES['Nhà nghỉ bình dân'], 'motel')

        candidates = [_make_candidate(i, 'Nhà hàng') for i in range(1, 12)]
        accom_names = list(imp.ACCOMMODATION_QUOTAS.keys())
        for idx, cat in enumerate(accom_names, start=500):
            candidates.append(_make_candidate(idx, cat, price=350000))

        selected = imp.select_balanced_region_places(candidates, limit=5)
        selected_cats = {c.category_name for c in selected}
        for cat in accom_names:
            self.assertIn(cat, selected_cats, f'Accommodation category {cat} must be added beyond limit')
            self.assertEqual(imp.infer_price_unit(cat, 350000), 'PER_NIGHT')
        self.assertIsNone(imp.infer_price_unit('Khách sạn', None))
        self.assertEqual(imp.infer_price_unit('Cà phê', 45000), 'PER_PERSON')

    def test_scaled_target_quotas_include_all_five_categories_for_small_limits(self) -> None:
        for limit in (25, 30):
            quotas = imp.scale_target_quotas(limit)
            self.assertEqual(set(quotas.keys()), set(imp.TARGET_QUOTAS.keys()))
            self.assertTrue(all(v >= 1 for v in quotas.values()), f'Expected >=1 per category for limit={limit}: {quotas}')
            self.assertLessEqual(sum(quotas.values()), limit)

            candidates: list[imp.RawOsmCandidate] = []
            idx = 1
            for cat in imp.TARGET_QUOTAS:
                for _ in range(15):
                    candidates.append(_make_candidate(idx, cat))
                    idx += 1
            selected = imp.select_balanced_region_places(candidates, limit=limit)
            selected_cats = {c.category_name for c in selected}
            self.assertEqual(selected_cats, set(imp.TARGET_QUOTAS.keys()))
            self.assertEqual(len(selected), limit)

    def test_merge_preserves_opening_hours_and_cloudinary_urls(self) -> None:
        existing_hours = [{'weekday': 1, 'open': '08:00', 'close': '17:00', 'overnight': False}]
        existing = [
            {
                'place_id': str(uuid.uuid5(imp.OSM_NAMESPACE, 'osm:node:1')),
                'external_id': 'osm:node:1',
                'name': 'Bảo tàng Test',
                'category_name': 'Bảo tàng',
                'latitude': 21.0285,
                'longitude': 105.8542,
                'price': 50000,
                'opening_hours': existing_hours,
                'image_url': 'https://res.cloudinary.com/demo/image/upload/v1/place1.jpg',
                'image': {
                    'cloudinary_url': 'https://res.cloudinary.com/demo/image/upload/v1/place1.jpg',
                    'image_url': 'https://commons.example/place1.jpg',
                },
            },
            {
                'place_id': str(uuid.uuid5(imp.OSM_NAMESPACE, 'osm:node:2')),
                'external_id': 'osm:node:2',
                'name': 'Absent From New Extract',
                'category_name': 'Nhà hàng',
                'latitude': 21.02,
                'longitude': 105.85,
                'price': 80000,
                'opening_hours': [],
            },
        ]
        new_records = [
            {
                'place_id': str(uuid.uuid5(imp.OSM_NAMESPACE, 'osm:node:1')),
                'external_id': 'osm:node:1',
                'name': 'Bảo tàng Test',
                'category_name': 'Bảo tàng',
                'latitude': 21.0285,
                'longitude': 105.8542,
                'price': 50000,
                'opening_hours': [],
                'image_url': None,
                'image': {'image_url': 'https://commons.example/new1.jpg'},
            },
        ]
        merged, report = imp.merge_with_existing_records(new_records, existing)
        by_ext = {r['external_id']: r for r in merged}
        self.assertEqual(by_ext['osm:node:1']['opening_hours'], existing_hours)
        self.assertEqual(
            by_ext['osm:node:1']['image']['cloudinary_url'],
            'https://res.cloudinary.com/demo/image/upload/v1/place1.jpg',
        )
        self.assertEqual(
            by_ext['osm:node:1']['image_url'],
            'https://res.cloudinary.com/demo/image/upload/v1/place1.jpg',
        )
        self.assertIn('osm:node:2', by_ext)
        self.assertEqual(report['preserved_opening_hours_count'], 1)
        self.assertEqual(report['existing_retained_missing_from_pbf'], 1)

    def test_dry_run_sends_zero_http_write_requests(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            in_file = tmp_path / 'in.json'
            existing_file = tmp_path / 'existing.json'
            report_file = tmp_path / 'report.json'
            sample = [{
                'place_id': str(uuid.uuid4()),
                'external_id': 'osm:node:99',
                'name': 'Dry Run Cafe',
                'name_vi': 'Dry Run Cafe',
                'category_name': 'Cà phê',
                'province': 'Hà Nội',
                'latitude': 21.0285,
                'longitude': 105.8542,
                'price': 45000,
                'opening_hours': [],
            }]
            in_file.write_text(json.dumps(sample), encoding='utf-8')
            existing_file.write_text(json.dumps(sample), encoding='utf-8')

            mock_session = MagicMock()
            args = argparse.Namespace(
                input=str(in_file),
                gateway='http://127.0.0.1:59999',
                admin_email='',
                admin_password='',
                replace_legacy_demo=False,
                skip_media=True,
                dry_run=True,
                existing_file=str(existing_file),
                report=str(report_file),
            )
            with patch('osm_importer.requests.Session', side_effect=AssertionError('dry-run must not open HTTP session')):
                rc = imp.cmd_import(args, session=mock_session)
            self.assertEqual(rc, 0)
            mock_session.request.assert_not_called()
            mock_session.post.assert_not_called()
            mock_session.patch.assert_not_called()
            mock_session.put.assert_not_called()
            mock_session.delete.assert_not_called()
            report = json.loads(report_file.read_text(encoding='utf-8'))
            self.assertTrue(report['dry_run'])
            self.assertEqual(report['existing_retained'], 1)

    def test_normalize_text_collapses_whitespace_and_report_deduplicates_retained(self) -> None:
        self.assertEqual(imp.normalize_text('  Hồ   Xuân\t\nHương  Đà   Lạt '), 'ho xuan huong da lat')
        self.assertEqual(imp.normalize_text('Đồi   chè   Cầu Đất'), 'doi che cau dat')

        existing = [{
            'place_id': 'pid-1',
            'external_id': 'osm:node:1',
            'name': 'Trùng Địa Điểm',
            'latitude': 21.0285,
            'longitude': 105.8542,
            'opening_hours': [],
        }]
        # Two extracted records matching the exact same existing place
        records = [
            {
                'place_id': 'pid-1',
                'external_id': 'osm:node:1',
                'name': 'Trùng Địa Điểm',
                'category_name': 'Danh lam thắng cảnh',
                'province': 'Hà Nội',
                'latitude': 21.0285,
                'longitude': 105.8542,
                'price': 0,
                'price_unit': 'PER_PERSON',
                'opening_hours': [],
            },
            {
                'place_id': 'pid-dup',
                'external_id': 'osm:node:2',
                'name': 'Trùng Địa Điểm',
                'category_name': 'Danh lam thắng cảnh',
                'province': 'Hà Nội',
                'latitude': 21.0286,
                'longitude': 105.8542,
                'price': 0,
                'price_unit': 'PER_PERSON',
                'opening_hours': [],
            },
        ]
        report = imp.build_import_report(records, existing, [])
        self.assertEqual(report['existing_total'], 1)
        self.assertLessEqual(report['existing_retained'], report['existing_total'])
        self.assertEqual(report['existing_retained'], 1)

    def test_way_sampling_and_manifest_tag_classification(self) -> None:
        refs = list(range(1, 101)) + [1]  # closed polygon with 100 unique nodes
        sampled = imp._sample_way_refs(refs, max_nodes=20)
        self.assertEqual(len(sampled), 20)
        self.assertEqual(sampled[0], 1)
        self.assertEqual(sampled[-1], 100)
        self.assertGreater(sampled[10], 45)

        self.assertEqual(imp.classify_poi({'natural': 'water', 'name': 'Hồ Xuân Hương'}), 'Danh lam thắng cảnh')
        self.assertEqual(imp.classify_poi({'amenity': 'ferry_terminal', 'name': 'Bến thuyền Tam Cốc'}), 'Điểm tham quan')
        self.assertEqual(imp.classify_poi({'historic': 'bridge', 'name': 'Chùa Cầu Hội An'}), 'Danh lam thắng cảnh')
        self.assertEqual(imp.classify_poi({'railway': 'station', 'name': 'Ga Đà Lạt'}), 'Điểm tham quan')
        self.assertEqual(imp.classify_poi({'leisure': 'garden', 'name': 'Vườn hoa thành phố Đà Lạt'}), 'Danh lam thắng cảnh')

    def test_region_configs_align_hue_and_hoi_an_with_legacy_aliases(self) -> None:
        by_key = {cfg['key']: cfg for cfg in imp.REGION_CONFIGS}
        self.assertEqual(by_key['hoi-an']['province'], 'Đà Nẵng')
        self.assertIn('Quảng Nam', by_key['hoi-an'].get('aliases', []))
        self.assertEqual(by_key['hue']['province'], 'Huế')
        self.assertIn('Thừa Thiên Huế', by_key['hue'].get('aliases', []))

    def test_inferred_price_unit_is_only_suggested_and_never_sent_in_post_or_patch(self) -> None:
        # 1. merge_with_existing_records writes only suggested_price_unit, never price_unit
        new_rec = [{
            'place_id': 'pid-infer-1',
            'external_id': 'osm:node:901',
            'name': 'Quán Cà Phê Mẫu',
            'category_name': 'Cà phê',
            'latitude': 21.0285,
            'longitude': 105.8542,
            'price': 45000,
            'opening_hours': [],
        }]
        existing_rec = [{
            'place_id': 'pid-infer-2',
            'external_id': 'osm:node:902',
            'name': 'Khách Sạn Mẫu Cũ',
            'category_name': 'Khách sạn',
            'latitude': 21.03,
            'longitude': 105.86,
            'price': 500000,
            'opening_hours': [],
        }]
        merged, _ = imp.merge_with_existing_records(new_rec, existing_rec)
        by_ext = {r['external_id']: r for r in merged}
        self.assertNotIn('price_unit', by_ext['osm:node:901'])
        self.assertEqual(by_ext['osm:node:901']['suggested_price_unit'], 'PER_PERSON')
        self.assertNotIn('price_unit', by_ext['osm:node:902'])
        self.assertEqual(by_ext['osm:node:902']['suggested_price_unit'], 'PER_NIGHT')

        # 2. dry-run report counts suggested_price_unit separately from confirmed price_unit
        report = imp.build_import_report(merged, existing_rec, [])
        self.assertEqual(report['priced_with_unit_count'], 0)
        self.assertEqual(report['suggested_price_unit_count'], 2)

        # 3. cmd_import POST/PATCH must omit inferred price_unit and suggested_price_unit
        with tempfile.TemporaryDirectory() as tmp:
            in_file = Path(tmp) / 'import.json'
            records = [
                {
                    'place_id': 'pid-new-inferred',
                    'external_id': 'osm:node:1001',
                    'name': 'Cafe Mới Chưa Xác Nhận Đơn Vị',
                    'category_name': 'Cà phê',
                    'province': 'Hà Nội',
                    'country': 'Việt Nam',
                    'latitude': 21.0285,
                    'longitude': 105.8542,
                    'price': 45000,
                    'opening_hours': [],
                },
                {
                    'place_id': 'pid-new-confirmed',
                    'external_id': 'osm:node:1002',
                    'name': 'Cafe Đã Xác Nhận Đơn Vị',
                    'category_name': 'Cà phê',
                    'province': 'Hà Nội',
                    'country': 'Việt Nam',
                    'latitude': 21.031,
                    'longitude': 105.859,
                    'price': 55000,
                    'price_unit': 'PER_PERSON',
                    'opening_hours': [],
                },
                {
                    'place_id': 'pid-dup',
                    'external_id': 'osm:node:1003',
                    'name': 'Quán Cũ Thiếu Đơn Vị',
                    'name_en': 'Existing Cafe EN',
                    'category_name': 'Cà phê',
                    'province': 'Hà Nội',
                    'country': 'Việt Nam',
                    'latitude': 21.04,
                    'longitude': 105.87,
                    'price': 40000,
                    'opening_hours': [],
                },
            ]
            in_file.write_text(json.dumps(records), encoding='utf-8')

            sent_places_writes: list[tuple[str, str, dict[str, object]]] = []

            def fake_gw_call(_session, _gw, _service, path, method='GET', body=None, token=None, version=None):
                base_path = path.split('?', 1)[0]
                if base_path == '/admin/categories' and method == 'GET':
                    return 200, {'items': [{'category_id': 'cat-cafe', 'code': 'cafe', 'name': 'Cà phê'}], 'next_cursor': None}
                if base_path == '/admin/categories' and method == 'POST':
                    return 201, {'category_id': f"cat-{(body or {}).get('code', 'x')}", **(body or {})}
                if base_path == '/admin/geographic-units' and method == 'GET':
                    return 200, {'items': [
                        {'geographic_unit_id': 'geo-vn', 'level': 'COUNTRY', 'name': 'Việt Nam'},
                        {'geographic_unit_id': 'geo-hn', 'level': 'PROVINCE', 'name': 'Hà Nội'},
                    ], 'next_cursor': None}
                if base_path == '/admin/places' and method == 'GET':
                    return 200, {'items': [{
                        'place_id': 'pid-dup',
                        'name': 'Quán Cũ Thiếu Đơn Vị',
                        'latitude': 21.04,
                        'longitude': 105.87,
                        'price': 40000,
                        'price_unit': None,
                        'opening_hours': [],
                        'status': 'PUBLISHED',
                        'version': 1,
                    }], 'next_cursor': None}
                if base_path.startswith('/admin/places') and method in ('POST', 'PATCH'):
                    sent_places_writes.append((method, base_path, dict(body or {})))
                    return (201 if method == 'POST' else 200), {
                        'place_id': 'pid-created' if method == 'POST' else 'pid-dup',
                        'name': (body or {}).get('name', 'Quán Cũ Thiếu Đơn Vị'),
                        'latitude': (body or {}).get('latitude', 21.04),
                        'longitude': (body or {}).get('longitude', 105.87),
                        'status': 'PUBLISHED',
                        'version': 2,
                    }
                if base_path.endswith('/status') and method == 'PUT':
                    return 200, {'place_id': base_path.split('/')[3], 'status': 'PUBLISHED', 'version': 3}
                raise AssertionError(f'Unexpected call: {method} {path}')

            args = argparse.Namespace(
                input=str(in_file),
                gateway='http://127.0.0.1:59999',
                admin_email='admin@example.invalid',
                admin_password='synthetic-password',
                replace_legacy_demo=False,
                skip_media=True,
                dry_run=False,
            )
            with patch('osm_importer.admin_login', return_value='synthetic-token'), \
                 patch('osm_importer.gw_call', side_effect=fake_gw_call):
                rc = imp.cmd_import(args, session=MagicMock())
            self.assertEqual(rc, 0)
            self.assertEqual(len(sent_places_writes), 3)

            post_inferred = next(b for m, _, b in sent_places_writes if m == 'POST' and b['name'] == 'Cafe Mới Chưa Xác Nhận Đơn Vị')
            self.assertNotIn('price_unit', post_inferred)
            self.assertNotIn('suggested_price_unit', post_inferred)

            post_confirmed = next(b for m, _, b in sent_places_writes if m == 'POST' and b['name'] == 'Cafe Đã Xác Nhận Đơn Vị')
            self.assertEqual(post_confirmed.get('price_unit'), 'PER_PERSON')
            self.assertNotIn('suggested_price_unit', post_confirmed)

            patch_dup = next(b for m, _, b in sent_places_writes if m == 'PATCH')
            self.assertEqual(patch_dup.get('name_en'), 'Existing Cafe EN')
            self.assertNotIn('price_unit', patch_dup)
            self.assertNotIn('suggested_price_unit', patch_dup)

    def test_cmd_import_resolves_province_by_code_or_alias_and_never_autocreates(self) -> None:
        geos = [
            {'id': 'geo-vn', 'level': 'COUNTRY', 'code': 'VN', 'name': 'Việt Nam', 'parent_id': None, 'aliases': []},
            {'id': 'geo-hn', 'level': 'PROVINCE', 'code': '01', 'name': 'Hà Nội', 'parent_id': 'geo-vn', 'aliases': []},
            {'id': 'geo-dn', 'level': 'PROVINCE', 'code': '48', 'name': 'Đà Nẵng', 'parent_id': 'geo-vn', 'aliases': ['Quảng Nam']},
            {'id': 'geo-hue-dist', 'level': 'DISTRICT', 'code': 'D-HUE', 'name': 'Huế', 'parent_id': 'geo-vn', 'aliases': []},
            {'id': 'geo-hue-prov', 'level': 'PROVINCE', 'code': '46', 'name': 'Huế', 'parent_id': 'geo-vn', 'aliases': ['Thừa Thiên Huế']},
        ]
        # By official code (even if name differs slightly)
        self.assertEqual(imp.resolve_province_id(geos, 'geo-vn', 'TP. Hà Nội', province_code='01'), 'geo-hn')
        # By legacy V4 code alias
        self.assertEqual(imp.resolve_province_id(geos, 'geo-vn', 'Unknown', province_code='DNG'), 'geo-dn')
        # By province alias
        self.assertEqual(imp.resolve_province_id(geos, 'geo-vn', 'Quảng Nam'), 'geo-dn')
        # Must match PROVINCE level, not DISTRICT
        self.assertEqual(imp.resolve_province_id(geos, 'geo-vn', 'Huế'), 'geo-hue-prov')
        # Unrecognized spelling returns None
        self.assertIsNone(imp.resolve_province_id(geos, 'geo-vn', 'Tỉnh Không Tồn Tại'))

        with tempfile.TemporaryDirectory() as tmp:
            in_file = Path(tmp) / 'unknown_prov.json'
            in_file.write_text(json.dumps([{
                'place_id': 'pid-bad-prov',
                'external_id': 'osm:node:9999',
                'name': 'Điểm Tỉnh Lạ',
                'category_name': 'Cà phê',
                'province': 'Tỉnh Không Tồn Tại',
                'country': 'Việt Nam',
                'latitude': 10.77,
                'longitude': 106.7,
                'price': None,
                'opening_hours': [],
            }]), encoding='utf-8')
            geo_posts: list[dict[str, object]] = []
            place_posts: list[dict[str, object]] = []

            def fake_gw_call(_session, _gw, _service, path, method='GET', body=None, token=None, version=None):
                base_path = path.split('?', 1)[0]
                if base_path == '/admin/categories' and method == 'GET':
                    return 200, {'items': [{'category_id': 'cat-cafe', 'code': 'cafe', 'name': 'Cà phê'}], 'next_cursor': None}
                if base_path == '/admin/categories' and method == 'POST':
                    return 201, {'category_id': f"cat-{(body or {}).get('code', 'x')}", **(body or {})}
                if base_path == '/admin/geographic-units' and method == 'GET':
                    return 200, {'items': geos, 'next_cursor': None}
                if base_path == '/admin/geographic-units' and method == 'POST':
                    geo_posts.append(dict(body or {}))
                    return 201, {'id': 'should-not-happen'}
                if base_path == '/admin/places' and method == 'GET':
                    return 200, {'items': [], 'next_cursor': None}
                if base_path == '/admin/places' and method == 'POST':
                    place_posts.append(dict(body or {}))
                    return 201, {'place_id': 'should-not-happen', 'version': 1}
                raise AssertionError(f'Unexpected call: {method} {path}')

            args = argparse.Namespace(
                input=str(in_file),
                gateway='http://127.0.0.1:59999',
                admin_email='admin@example.invalid',
                admin_password='synthetic-password',
                replace_legacy_demo=False,
                skip_media=True,
                dry_run=False,
            )
            with patch('osm_importer.admin_login', return_value='synthetic-token'), \
                 patch('osm_importer.gw_call', side_effect=fake_gw_call):
                rc = imp.cmd_import(args, session=MagicMock())
            self.assertEqual(rc, 1)
            self.assertEqual(geo_posts, [], 'cmd_import must never auto-POST a new province')
            self.assertEqual(place_posts, [], 'Record with unresolved province must be skipped')


if __name__ == '__main__':
    unittest.main()
