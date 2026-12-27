"""Batch pricing importer for Plan 02 Phase 3 PR 2 (A5).

Dry-run by default: previews diffs, enforces source/verified_at for VERIFIED and FREE,
splits price_source_url (public) vs price_source_note (admin-only), writes backups under
.local/, and reports central-area >= 60% coverage (P3-6).
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request

VALID_UNITS = {'PER_ITEM', 'PER_PERSON', 'PER_TICKET', 'PER_VISIT', 'PER_NIGHT'}
VALID_STATUSES = {'UNKNOWN', 'FREE', 'VERIFIED'}


def validate_price_row(row: dict) -> list[str]:
    errors: list[str] = []
    if not row.get('place_id') and not row.get('offering_id'):
        errors.append('missing place_id or offering_id')
    status = str(row.get('price_status') or 'UNKNOWN').upper()
    if status not in VALID_STATUSES:
        errors.append(f'invalid price_status: {status}')
    unit = row.get('price_unit')
    if unit is not None and unit != '' and unit not in VALID_UNITS:
        errors.append(f'invalid price_unit: {unit}')
    pmin = row.get('price_min')
    pmax = row.get('price_max')
    if pmin is not None and pmin < 0:
        errors.append('negative price_min')
    if pmax is not None and pmax < 0:
        errors.append('negative price_max')
    if pmin is not None and pmax is not None and pmin > pmax:
        errors.append('price_min > price_max')
    currency = row.get('currency') or 'VND'
    if currency != 'VND':
        errors.append(f'unsupported currency: {currency}')
    source_url = (row.get('price_source_url') or '').strip()
    source_note = (row.get('price_source_note') or '').strip()
    verified_at = (row.get('price_verified_at') or '').strip()
    if status in ('VERIFIED', 'FREE'):
        if not source_url and not source_note:
            errors.append(f'{status} requires price_source_url or price_source_note')
        if not verified_at:
            errors.append(f'{status} requires price_verified_at')
    if status == 'FREE':
        if (pmin is not None and pmin != 0) or (pmax is not None and pmax != 0):
            errors.append('FREE must have price_min/price_max as 0 or null')
    if status == 'VERIFIED' and pmin is None and pmax is None:
        errors.append('VERIFIED requires price_min or price_max')
    return errors


def build_patch_payload(row: dict) -> dict:
    payload: dict = {'currency': row.get('currency') or 'VND'}
    for field in (
        'price_min',
        'price_max',
        'price_unit',
        'price_status',
        'price_source_url',
        'price_source_note',
        'price_verified_at',
    ):
        if field in row:
            payload[field] = row[field]
    return payload


def summarize_coverage(rows: list[dict], central_place_ids: set[str] | None = None) -> dict:
    target = [r for r in rows if central_place_ids is None or str(r.get('place_id')) in central_place_ids]
    total = len(target)
    covered = sum(1 for r in target if str(r.get('price_status') or 'UNKNOWN').upper() in ('VERIFIED', 'FREE'))
    ratio = (covered / total) if total else 0.0
    return {
        'total': total,
        'covered': covered,
        'ratio': round(ratio, 4),
        'meets_60_percent': ratio >= 0.60 if total else False,
    }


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


def run_import(gateway: str, rows: list[dict], batch_id: str, apply: bool = False, token: str | None = None, backup_dir: Path | None = None, central_ids: set[str] | None = None, http_fn=_http_json) -> dict:
    invalid = []
    valid_rows = []
    for idx, row in enumerate(rows):
        errs = validate_price_row(row)
        if errs:
            invalid.append({'index': idx, 'place_id': row.get('place_id'), 'offering_id': row.get('offering_id'), 'errors': errs})
        else:
            valid_rows.append(row)
    report: dict = {
        'batch_id': batch_id,
        'mode': 'apply' if apply else 'dry-run',
        'total': len(rows),
        'valid': len(valid_rows),
        'invalid': invalid,
        'updated': 0,
        'skipped': 0,
        'diffs': [],
        'coverage': summarize_coverage(valid_rows, central_ids),
    }
    if invalid:
        return report
    backups = []
    for row in valid_rows:
        if row.get('offering_id'):
            path = f"/api/catalog/api/v1/admin/offerings/{urllib.parse.quote(str(row['offering_id']))}"
        else:
            path = f"/api/catalog/api/v1/admin/places/{urllib.parse.quote(str(row['place_id']))}"
        patch = build_patch_payload(row)
        if not apply:
            report['diffs'].append({'path': path, 'patch': patch})
            continue
        current = http_fn(gateway, path, token=token)
        backups.append({'path': path, 'before': current})
        version = int(current['version'])
        http_fn(gateway, path, token=token, method='PATCH', body=patch, if_match=version)
        report['updated'] += 1
    if apply and backups and backup_dir is not None:
        backup_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        backup_path = backup_dir / f'prices-backup-{batch_id}-{stamp}.json'
        backup_path.write_text(json.dumps({'batch_id': batch_id, 'items': backups}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        report['backup_file'] = str(backup_path)
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--gateway', required=True)
    parser.add_argument('--input', required=True)
    parser.add_argument('--batch-id', required=True)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--central-ids', help='Optional JSON file containing central-area place IDs')
    parser.add_argument('--token-env', default='ADMIN_BEARER_TOKEN')
    args = parser.parse_args(argv)
    import os
    rows = json.loads(Path(args.input).read_text(encoding='utf-8'))
    central_ids = set(json.loads(Path(args.central_ids).read_text(encoding='utf-8'))) if args.central_ids else None
    token = os.environ.get(args.token_env)
    report = run_import(args.gateway, rows, args.batch_id, apply=args.apply, token=token, backup_dir=Path('.local/backups'), central_ids=central_ids)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if report['invalid'] else 0


if __name__ == '__main__':
    sys.exit(main())
