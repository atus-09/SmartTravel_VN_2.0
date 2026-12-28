"""Phase 8 Mekong expansion tests: R1 <=256 guard, X18 valid_from ordering, P8-2 WARD special zone, and P8-03 idempotency."""
from __future__ import annotations

import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import import_admin_units
import sync_destinations


class FakeCatalogApi:
    def __init__(self, geo_units=None, destinations=None):
        self.geo_units = [dict(g) for g in (geo_units or [])]
        self.destinations = [dict(d) for d in (destinations or [])]
        self.calls: list[tuple[str, str]] = []
        self._next_id = 1000

    def __call__(self, method: str, path: str, body=None, version=None):
        clean_path = path.split('?', 1)[0]
        self.calls.append((method, clean_path))
        if method == 'GET' and clean_path == '/admin/geographic-units':
            return 200, {'items': [dict(g) for g in self.geo_units], 'next_cursor': None}
        if method == 'PATCH' and clean_path.startswith('/admin/geographic-units/'):
            gid = clean_path.rsplit('/', 1)[1]
            for g in self.geo_units:
                if g['id'] == gid:
                    g.update(body or {})
                    g['version'] = g.get('version', 1) + 1
                    return 200, dict(g)
            return 404, {'code': 'NOT_FOUND'}
        if method == 'POST' and clean_path == '/admin/geographic-units':
            parent = next((g for g in self.geo_units if g['id'] == body['parent_id']), None)
            if not parent or (parent.get('valid_from') and body['valid_from'] < parent['valid_from']):
                return 422, {'code': 'CHILD_VALID_BEFORE_PARENT'}
            self._next_id += 1
            created = {**body, 'id': f'geo-{self._next_id}', 'geographic_unit_id': f'geo-{self._next_id}', 'version': 1}
            self.geo_units.append(created)
            return 201, dict(created)
        if method == 'GET' and clean_path == '/admin/destinations':
            return 200, {'items': [dict(d) for d in self.destinations], 'next_cursor': None}
        if method == 'POST' and clean_path == '/admin/destinations':
            self._next_id += 1
            created = {**body, 'destination_id': f'dest-{self._next_id}', 'version': 1}
            self.destinations.append(created)
            return 201, dict(created)
        if method == 'PATCH' and clean_path.startswith('/admin/destinations/'):
            did = clean_path.rsplit('/', 1)[1]
            for d in self.destinations:
                if d['destination_id'] == did:
                    d.update(body or {})
                    d['version'] = d.get('version', 1) + 1
                    return 200, dict(d)
            return 404, {'code': 'NOT_FOUND'}
        return 404, {'code': 'UNEXPECTED'}


class Phase8MekongTests(unittest.TestCase):
    def _base_units(self):
        return [
            {'id': 'vn', 'level': 'COUNTRY', 'code': 'VN', 'name': 'Việt Nam', 'version': 1},
            {'id': 'ct', 'level': 'PROVINCE', 'code': 'CT', 'name': 'Cần Thơ', 'valid_from': '2026-01-01', 'aliases': [], 'version': 1},
            {'id': 'ag', 'level': 'PROVINCE', 'code': 'AG', 'name': 'An Giang', 'valid_from': '2026-01-01', 'aliases': [], 'version': 1},
        ]

    def test_p8_01_province_geo_unit_limit_256_allowed_and_257_rejected(self):
        manifest_256 = {
            'provinces': [{
                'code': '92', 'name': 'Cần Thơ', 'aliases': ['Hậu Giang', 'Sóc Trăng'],
                'wards': [{'code': f'92-W{i:03d}', 'name': f'Phường {i}'} for i in range(255)],
            }],
        }
        api_ok = FakeCatalogApi(geo_units=self._base_units())
        rep_ok = import_admin_units.sync_admin_units(manifest_256, api_ok, dry_run=True)
        self.assertEqual(rep_ok['errors'], [])
        self.assertEqual(rep_ok['province_unit_counts']['92'], 256)

        manifest_257 = {
            'provinces': [{
                'code': '92', 'name': 'Cần Thơ', 'aliases': ['Hậu Giang', 'Sóc Trăng'],
                'wards': [{'code': f'92-W{i:03d}', 'name': f'Phường {i}'} for i in range(256)],
            }],
        }
        api_over = FakeCatalogApi(geo_units=self._base_units())
        rep_over = import_admin_units.sync_admin_units(manifest_257, api_over, dry_run=False)
        self.assertEqual(len(rep_over['errors']), 1)
        self.assertIn('256', rep_over['errors'][0])
        self.assertEqual(rep_over['wards_created'], 0)

    def test_p8_02b_x18_patches_province_before_ward_and_p8_2_phu_quoc_ward(self):
        api = FakeCatalogApi(geo_units=self._base_units())
        manifest = {
            'provinces': [
                {
                    'code': '92', 'name': 'Cần Thơ', 'valid_from': '2025-07-01',
                    'aliases': ['Hậu Giang', 'Sóc Trăng'],
                    'wards': [{'code': '92-NK', 'name': 'Phường Ninh Kiều'}],
                },
                {
                    'code': '91', 'name': 'An Giang', 'valid_from': '2025-07-01',
                    'aliases': ['Kiên Giang'],
                    'wards': [{'code': '91-PQ', 'name': 'Đặc khu Phú Quốc'}],
                },
            ],
        }
        first = import_admin_units.sync_admin_units(manifest, api, dry_run=False)
        self.assertEqual(first['errors'], [])
        self.assertEqual(first['provinces_patched'], 2)
        self.assertEqual(first['wards_created'], 2)
        phu_quoc = next(g for g in api.geo_units if g.get('code') == '91-PQ')
        self.assertEqual(phu_quoc['level'], 'WARD')
        can_tho = next(g for g in api.geo_units if g['id'] == 'ct')
        self.assertEqual(can_tho['code'], '92')
        self.assertEqual(can_tho['valid_from'], '2025-07-01')

        # P8-03: second run creates 0 duplicates
        second = import_admin_units.sync_admin_units(manifest, api, dry_run=False)
        self.assertEqual(second['errors'], [])
        self.assertEqual(second['provinces_patched'], 0)
        self.assertEqual(second['wards_created'], 0)
        self.assertEqual(second['wards_unchanged'], 2)

    def test_p8_1_sync_eight_mekong_destinations_idempotent(self):
        api = FakeCatalogApi(geo_units=self._base_units())
        manifest = {
            'destinations': [
                {'name': name, 'geographic_unit_ids': [f'w-{i}'], 'aliases': []}
                for i, name in enumerate([
                    'Ninh Kiều', 'Cái Răng', 'Phong Điền', 'Sóc Trăng',
                    'Châu Đốc – Núi Sam', 'Tịnh Biên – Trà Sư', 'Hà Tiên', 'Phú Quốc',
                ])
            ],
        }
        first = sync_destinations.sync_destinations(manifest, api, dry_run=False)
        self.assertEqual(first['errors'], [])
        self.assertEqual(first['created'], 8)
        second = sync_destinations.sync_destinations(manifest, api, dry_run=False)
        self.assertEqual(second['errors'], [])
        self.assertEqual(second['created'], 0)
        self.assertEqual(second['unchanged'], 8)


if __name__ == '__main__':
    unittest.main()
