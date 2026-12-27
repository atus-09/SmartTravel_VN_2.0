"""Unit tests for backend/infra/import_admin_units.py."""
from __future__ import annotations

from pathlib import Path
import sys
import unittest
import uuid

INFRA_DIR = Path(__file__).resolve().parent
if str(INFRA_DIR) not in sys.path:
    sys.path.insert(0, str(INFRA_DIR))

import import_admin_units as mod  # noqa: E402


class FakeGeoApi:
    def __init__(self, initial: list[dict[str, object]]) -> None:
        self.rows = [dict(r) for r in initial]
        self.calls: list[tuple[str, str, object, int | None]] = []

    def __call__(self, method: str, path: str, body=None, version: int | None = None):
        self.calls.append((method, path, body, version))
        base = path.split('?', 1)[0]
        if method == 'GET' and base == '/admin/geographic-units':
            return 200, {'items': [dict(r) for r in self.rows], 'next_cursor': None}
        if method == 'POST' and base == '/admin/geographic-units':
            created = {'id': str(uuid.uuid4()), 'version': 1, **dict(body)}
            self.rows.append(created)
            return 201, dict(created)
        if method == 'PATCH' and base.startswith('/admin/geographic-units/'):
            target_id = base.rsplit('/', 1)[-1]
            row = next(r for r in self.rows if r['id'] == target_id)
            assert version == row['version'], f'If-Match mismatch: {version} != {row["version"]}'
            row.update(dict(body))
            row['version'] = int(row['version']) + 1
            return 200, dict(row)
        raise AssertionError(f'Unexpected call: {method} {path}')


class TestImportAdminUnits(unittest.TestCase):
    def _hcm_manifest(self) -> dict[str, object]:
        wards = [
            {'code': f'79-W{i:03d}', 'name': f'Phường {i:03d}', 'aliases': [f'Phường Cũ {i:03d}']}
            for i in range(1, 168)
        ]
        wards.append({'code': '79-CD', 'name': 'Đặc khu Côn Đảo', 'aliases': ['Huyện Côn Đảo'], 'level': 'SPECIAL_ZONE'})
        return {
            'provinces': [
                {'code': 'HCM', 'name': 'Thành phố Hồ Chí Minh', 'valid_from': '2025-07-01', 'aliases': ['Sài Gòn'], 'wards': wards},
            ]
        }

    def test_dry_run_sends_zero_writes(self) -> None:
        api = FakeGeoApi([
            {'id': 'vn', 'level': 'COUNTRY', 'code': 'VN', 'name': 'Việt Nam', 'parent_id': None, 'aliases': [], 'version': 1},
            {'id': 'hcm', 'level': 'PROVINCE', 'code': 'HCM', 'name': 'Thành phố Hồ Chí Minh', 'parent_id': 'vn', 'valid_from': '2026-01-01', 'aliases': [], 'version': 1},
        ])
        report = mod.sync_admin_units(self._hcm_manifest(), api, dry_run=True)
        self.assertEqual(report['errors'], [])
        self.assertEqual(report['provinces_patched'], 1)
        self.assertEqual(report['wards_created'], 168)
        writes = [c for c in api.calls if c[0] != 'GET']
        self.assertEqual(writes, [])

    def test_patches_province_code_and_valid_from_before_creating_168_wards_and_is_idempotent(self) -> None:
        api = FakeGeoApi([
            {'id': 'vn', 'level': 'COUNTRY', 'code': 'VN', 'name': 'Việt Nam', 'parent_id': None, 'aliases': [], 'version': 1},
            {'id': 'hcm', 'level': 'PROVINCE', 'code': 'HCM', 'name': 'Thành phố Hồ Chí Minh', 'parent_id': 'vn', 'valid_from': '2026-01-01', 'aliases': [], 'version': 2},
        ])
        first = mod.sync_admin_units(self._hcm_manifest(), api, dry_run=False)
        self.assertEqual(first['errors'], [])
        self.assertEqual(first['provinces_patched'], 1)
        self.assertEqual(first['wards_created'], 168)

        writes = [c for c in api.calls if c[0] != 'GET']
        # Province PATCH must run BEFORE the first ward POST (X18).
        self.assertEqual(writes[0][0], 'PATCH')
        self.assertEqual(writes[0][1], '/admin/geographic-units/hcm')
        self.assertEqual(writes[0][2]['code'], '79')
        self.assertEqual(writes[0][2]['valid_from'], '2025-07-01')
        self.assertEqual(writes[0][3], 2)
        self.assertEqual(writes[1][0], 'POST')

        # Côn Đảo must be stored as level=WARD.
        con_dao = next(r for r in api.rows if r['code'] == '79-CD')
        self.assertEqual(con_dao['level'], 'WARD')

        # Re-run must be strictly idempotent (0 creates, 0 patches).
        api.calls.clear()
        second = mod.sync_admin_units(self._hcm_manifest(), api, dry_run=False)
        self.assertEqual(second['errors'], [])
        self.assertEqual(second['provinces_patched'], 0)
        self.assertEqual(second['wards_created'], 0)
        self.assertEqual(second['wards_patched'], 0)
        self.assertEqual(second['wards_unchanged'], 168)
        self.assertEqual([c for c in api.calls if c[0] != 'GET'], [])


if __name__ == '__main__':
    unittest.main()
