"""Resync pricing events for ALL PUBLISHED places (Plan 02 Phase 3 X8).

Triggers a no-op pricing PATCH (sending current price_status back) for every PUBLISHED place
so Intelligence receives catalog.place.pricing.changed.v1 (including items: [] for UNKNOWN).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.parse
import urllib.request


def _http_json(base_url: str, path: str, token: str | None = None, method: str = 'GET', body: dict | None = None, if_match: int | None = None):
    headers = {'Accept': 'application/json'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    if body is not None:
        headers['Content-Type'] = 'application/json'
    if if_match is not None:
        headers['If-Match'] = f'"{if_match}"'
    req = urllib.request.Request(
        base_url.rstrip('/') + path,
        data=None if body is None else json.dumps(body).encode('utf-8'),
        headers=headers,
        method=method,
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = resp.read().decode('utf-8')
        return json.loads(raw) if raw else None


def resync_all_published(gateway: str, token: str | None = None, batch_size: int = 20, dry_run: bool = True, http_fn=_http_json) -> dict:
    published_ids: list[str] = []
    cursor = None
    while True:
        qs = f'/api/catalog/api/v1/places?limit=100' + (f'&cursor={urllib.parse.quote(cursor)}' if cursor else '')
        page = http_fn(gateway, qs, token=token)
        for item in page.get('items', []):
            published_ids.append(str(item['place_id']))
        cursor = page.get('next_cursor')
        if not cursor:
            break
    emitted = 0
    for start in range(0, len(published_ids), max(1, batch_size)):
        chunk = published_ids[start:start + max(1, batch_size)]
        for pid in chunk:
            if dry_run:
                continue
            detail = http_fn(gateway, f'/api/catalog/api/v1/admin/places/{urllib.parse.quote(pid)}', token=token)
            http_fn(
                gateway,
                f'/api/catalog/api/v1/admin/places/{urllib.parse.quote(pid)}',
                token=token,
                method='PATCH',
                body={'price_status': detail.get('price_status') or 'UNKNOWN'},
                if_match=int(detail['version']),
            )
            emitted += 1
    return {
        'published_count': len(published_ids),
        'emitted_count': emitted,
        'dry_run': dry_run,
        'counts_match': dry_run or emitted == len(published_ids),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--gateway', required=True)
    parser.add_argument('--batch-size', type=int, default=20)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--token-env', default='ADMIN_BEARER_TOKEN')
    args = parser.parse_args(argv)
    report = resync_all_published(
        args.gateway,
        token=os.environ.get(args.token_env),
        batch_size=args.batch_size,
        dry_run=not args.apply,
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report['counts_match'] else 1


if __name__ == '__main__':
    sys.exit(main())
