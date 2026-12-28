"""Unit tests for Phase 2 A3 scripts (sync_destinations, assign_wards_local, resync_destination_places, retire_test_data)."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest
import uuid

INFRA_DIR = Path(__file__).resolve().parent
if str(INFRA_DIR) not in sys.path:
    sys.path.insert(0, str(INFRA_DIR))

import assign_wards_local as awl  # noqa: E402
import resync_destination_places as rdp  # noqa: E402
import retire_test_data as rtd  # noqa: E402
import sync_destinations as sd  # noqa: E402


class TestPhase2GeoScripts(unittest.TestCase):
    def test_sync_destinations_preserves_5_existing_creates_6_new_and_enforces_100_ward_limit(self) -> None:
        existing = [
            {'destination_id': f'old-{i}', 'name': name, 'status': 'ACTIVE', 'geographic_unit_ids': ['old-dist'], 'aliases': [], 'version': 1}
            for i, name in enumerate([
                'Hoàn Kiếm & phố cổ', 'Trung tâm Quận 1', 'Ven biển Sơn Trà', 'Ngũ Hành Sơn', 'Hội An'
            ], start=1)
        ] + [
            {'destination_id': 'e2-hide', 'name': 'Đống Đa', 'status': 'ACTIVE', 'geographic_unit_ids': ['w-dd'], 'aliases': [], 'version': 2}
        ]
        calls = []

        def call(method, path, body=None, version=None):
            calls.append((method, path, body, version))
            base = path.split('?', 1)[0]
            if method == 'GET' and base == '/admin/destinations':
                return 200, {'items': [dict(d) for d in existing], 'next_cursor': None}
            if method == 'POST' and base == '/admin/destinations':
                row = {'destination_id': str(uuid.uuid4()), 'version': 1, **body}
                existing.append(row)
                return 201, row
            if method == 'PATCH' and base.startswith('/admin/destinations/'):
                return 200, {'destination_id': base.rsplit('/', 1)[-1], 'version': (version or 1) + 1}
            raise AssertionError(f'Unexpected {method} {path}')

        specs = [
            {'name': name, 'geographic_unit_ids': [f'w-{i}'], 'aliases': ['Quận 1'] if name == 'Trung tâm Quận 1' else []}
            for i, name in enumerate([
                'Hoàn Kiếm & phố cổ', 'Trung tâm Quận 1', 'Ven biển Sơn Trà', 'Ngũ Hành Sơn', 'Hội An',
                'Ba Đình', 'Hồ Tây', 'Chợ Lớn', 'Thủ Đức', 'Dĩ An', 'Mỹ Khê',
            ], start=1)
        ]
        report = sd.sync_destinations({'destinations': specs, 'hide_destination_ids': ['e2-hide']}, call, dry_run=False)
        self.assertEqual(report['errors'], [])
        self.assertEqual(report['preserved_updated'], 5)
        self.assertEqual(report['created'], 6)
        self.assertEqual(report['hidden'], 1)
        self.assertTrue(any(m == 'PATCH' and p == '/admin/destinations/old-2' and b.get('aliases') == ['Quận 1'] for m, p, b, _ in calls))
        self.assertTrue(any(m == 'PATCH' and p == '/admin/destinations/e2-hide' and b.get('status') == 'HIDDEN' for m, p, b, _ in calls))

        # Guard > 100 geographic_unit_ids
        too_big = sd.sync_destinations(
            {'destinations': [{'name': 'Too Wide', 'geographic_unit_ids': [f'w-{i}' for i in range(101)]}]},
            call, dry_run=True,
        )
        self.assertEqual(len(too_big['errors']), 1)

    def test_assign_wards_four_branches_apply_and_rollback(self) -> None:
        d_assign = awl.classify_ward_match(
            {'place_id': 'p1', 'province_id': 'hn', 'geographic_unit_id': 'hn', 'latitude': 21.0, 'longitude': 105.8},
            [{'ward_id': 'w1', 'province_id': 'hn'}],
            set(),
        )
        d_multi = awl.classify_ward_match(
            {'place_id': 'p2', 'province_id': 'hn', 'geographic_unit_id': 'hn', 'latitude': 21.0, 'longitude': 105.8},
            [{'ward_id': 'w1', 'province_id': 'hn'}, {'ward_id': 'w2', 'province_id': 'hn'}],
            set(),
        )
        d_miss = awl.classify_ward_match(
            {'place_id': 'p3', 'province_id': 'hn', 'geographic_unit_id': 'hn', 'latitude': None, 'longitude': None},
            [],
            set(),
        )
        d_manual = awl.classify_ward_match(
            {'place_id': 'p4', 'province_id': 'hn', 'geographic_unit_id': 'w-kept', 'latitude': 21.0, 'longitude': 105.8},
            [{'ward_id': 'w1', 'province_id': 'hn'}],
            {'p4'},
        )
        self.assertEqual(d_assign['decision'], 'PROPOSE_ASSIGN')
        self.assertEqual(d_multi['decision'], 'MANUAL_REVIEW_BOUNDARY')
        self.assertEqual(d_miss['decision'], 'KEEP_CURRENT_WITH_REASON')
        self.assertEqual(d_manual['decision'], 'SKIP_MANUAL_APPROVED')

        store = {'p1': {'place_id': 'p1', 'geographic_unit_id': 'hn', 'version': 1}}

        def call(method, path, body=None, version=None):
            pid = path.rsplit('/', 1)[-1]
            if method == 'GET':
                return 200, dict(store[pid])
            if method == 'PATCH':
                assert version == store[pid]['version']
                store[pid].update(body)
                store[pid]['version'] += 1
                return 200, dict(store[pid])
            raise AssertionError(method)

        with tempfile.TemporaryDirectory() as tmp:
            backup = Path(tmp) / 'batch.json'
            res = awl.apply_ward_assignments([d_assign, d_multi, d_miss, d_manual], call, backup, dry_run=False, batch_id='b-1')
            self.assertEqual(res['errors'], [])
            self.assertEqual(store['p1']['geographic_unit_id'], 'w1')
            saved = json.loads(backup.read_text(encoding='utf-8'))
            self.assertEqual(saved['batch_id'], 'b-1')

            rb = awl.rollback_ward_assignments(backup, call)
            self.assertEqual(rb['reverted'], 1)
            self.assertEqual(store['p1']['geographic_unit_id'], 'hn')

    def test_resync_and_retire_test_data(self) -> None:
        calls = []

        def call(method, path, body=None, version=None):
            calls.append((method, path, body, version))
            return 200, {'ok': True}

        r_resync = rdp.resync_places_for_wards(
            {'w1'},
            [{'place_id': 'p1', 'geographic_unit_id': 'w1', 'version': 2}, {'place_id': 'p2', 'geographic_unit_id': 'w2', 'version': 1}],
            call, dry_run=False,
        )
        self.assertEqual(r_resync, {'dry_run': False, 'matched': 1, 'touched': 1, 'errors': []})

        cands = rtd.find_test_candidates(
            [{'id': 'g1', 'name': 'Integration geographic-units 1', 'status': 'ACTIVE', 'version': 1}, {'id': 'g2', 'name': 'Hà Nội', 'status': 'ACTIVE', 'version': 1}],
            [{'destination_id': 'd1', 'name': 'Integration dest', 'status': 'ACTIVE', 'version': 1}],
            [{'id': 't1', 'name': 'synthetic tag', 'active': True, 'version': 1}],
        )
        self.assertEqual(len(cands['geographic_units']), 1)
        self.assertEqual(len(cands['destinations']), 1)
        self.assertEqual(len(cands['tags']), 1)
        ret = rtd.retire_test_data(cands, call, dry_run=False)
        self.assertEqual(ret['retired'], 3)
        self.assertEqual(ret['errors'], [])
        self.assertTrue(all(a['method'] == 'PATCH' for a in ret['actions']))


if __name__ == '__main__':
    unittest.main()
