import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import import_prices as ip
import resync_pricing_events as rp


class ImportPricesTests(unittest.TestCase):
    def test_rejects_verified_or_free_without_source_or_verified_at(self):
        errs_v = ip.validate_price_row({'place_id': 'p1', 'price_status': 'VERIFIED', 'price_min': 50000})
        self.assertTrue(any('price_source_url' in e for e in errs_v))
        self.assertTrue(any('price_verified_at' in e for e in errs_v))
        errs_f = ip.validate_price_row({'place_id': 'p1', 'price_status': 'FREE', 'price_min': 10000, 'price_source_url': 'https://a.invalid', 'price_verified_at': '2026-12-28T00:00:00Z'})
        self.assertTrue(any('FREE must have' in e for e in errs_f))
        errs_rng = ip.validate_price_row({'place_id': 'p1', 'price_status': 'VERIFIED', 'price_min': 90000, 'price_max': 50000, 'price_source_url': 'https://a.invalid', 'price_verified_at': '2026-12-28T00:00:00Z'})
        self.assertIn('price_min > price_max', errs_rng)

    def test_dry_run_apply_backup_and_60_percent_central_coverage(self):
        rows = [
            {'place_id': 'p1', 'price_status': 'VERIFIED', 'price_min': 50000, 'price_max': 150000, 'price_unit': 'PER_ITEM', 'price_source_url': 'https://example.invalid/menu', 'price_source_note': 'internal note', 'price_verified_at': '2026-12-28T00:00:00Z'},
            {'place_id': 'p2', 'price_status': 'FREE', 'price_min': 0, 'price_max': 0, 'price_unit': 'PER_TICKET', 'price_source_url': 'https://example.invalid/park', 'price_verified_at': '2026-12-28T00:00:00Z'},
            {'place_id': 'p3', 'price_status': 'UNKNOWN'},
        ]
        calls = []
        def stub(gateway, path, token=None, method='GET', body=None, if_match=None):
            calls.append((method, path, body, if_match))
            if method == 'GET':
                return {'place_id': path.split('/')[-1], 'version': 2, 'price_status': 'UNKNOWN'}
            return {'version': 3}

        dry = ip.run_import('http://127.0.0.1:58080', rows, 'b1', apply=False, central_ids={'p1', 'p2', 'p3'}, http_fn=stub)
        self.assertEqual(calls, [])
        self.assertTrue(dry['coverage']['meets_60_percent'])
        self.assertEqual(dry['coverage']['covered'], 2)

        with tempfile.TemporaryDirectory() as tmp:
            applied = ip.run_import('http://127.0.0.1:58080', rows, 'b1', apply=True, backup_dir=Path(tmp), central_ids={'p1', 'p2', 'p3'}, http_fn=stub)
            self.assertEqual(applied['updated'], 3)
            self.assertTrue(Path(applied['backup_file']).exists())
            saved = json.loads(Path(applied['backup_file']).read_text(encoding='utf-8'))
            self.assertEqual(len(saved['items']), 3)
            patch_call = next(c for c in calls if c[0] == 'PATCH' and c[1].endswith('/p1'))
            self.assertEqual(patch_call[2]['price_source_note'], 'internal note')
            self.assertEqual(patch_call[3], 2)

    def test_resync_covers_all_published_pages_including_unknown(self):
        patched = []
        def stub(gateway, path, token=None, method='GET', body=None, if_match=None):
            if method == 'GET' and path.startswith('/api/catalog/api/v1/places?'):
                if 'cursor=c2' in path:
                    return {'items': [{'place_id': 'p2'}], 'next_cursor': None}
                return {'items': [{'place_id': 'p1'}], 'next_cursor': 'c2'}
            if method == 'GET':
                pid = path.split('/')[-1]
                return {'place_id': pid, 'version': 4, 'price_status': 'UNKNOWN' if pid == 'p2' else 'VERIFIED'}
            patched.append((path, body, if_match))
            return {'version': 5}

        res = rp.resync_all_published('http://127.0.0.1:58080', dry_run=False, http_fn=stub)
        self.assertEqual(res['published_count'], 2)
        self.assertEqual(res['emitted_count'], 2)
        self.assertTrue(res['counts_match'])
        self.assertEqual(patched[1][1], {'price_status': 'UNKNOWN'})


if __name__ == '__main__':
    unittest.main()
