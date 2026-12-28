"""Synchronize the 11 Plan 02 Phase 2 tourism destinations via Catalog Admin API (A3, P2-1).

Preserves existing IDs for 5 existing destinations, creates only the 6 missing ones,
enforces <= 100 geographic_unit_ids per destination, updates destination_aliases (V13),
and optionally hides E2 areas via PATCH status=HIDDEN.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any
import unicodedata

MAX_DESTINATION_GEO_UNITS = 100

EXISTING_PRESERVED_NAMES = {
    'hoan kiem & pho co',
    'trung tam quan 1',
    'ven bien son tra',
    'ngu hanh son',
    'hoi an',
}


def normalize_text(value: str) -> str:
    value = value.replace('đ', 'd').replace('Đ', 'd')
    decomposed = unicodedata.normalize('NFKD', value)
    stripped = ''.join(ch for ch in decomposed if not unicodedata.combining(ch))
    return ' '.join(stripped.lower().split())


def read_all(call, path: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    cursor: str | None = None
    seen: set[str] = set()
    while True:
        suffix = f'{path}?limit=100' + (f'&cursor={cursor}' if cursor else '')
        st, data = call('GET', suffix)
        if st != 200 or not isinstance(data, dict):
            raise RuntimeError(f'GET {suffix} failed HTTP {st}: {data}')
        items.extend(data.get('items') or [])
        nxt = data.get('next_cursor')
        if not nxt or nxt in seen:
            break
        seen.add(nxt)
        cursor = nxt
    return items


def sync_destinations(
    manifest: dict[str, Any],
    call,
    dry_run: bool = True,
) -> dict[str, Any]:
    existing = read_all(call, '/admin/destinations')
    by_norm = {normalize_text(str(d.get('name') or d.get('name_vi') or '')): d for d in existing}
    by_id = {str(d.get('destination_id') or d.get('id')): d for d in existing}

    report: dict[str, Any] = {
        'dry_run': dry_run,
        'preserved_updated': 0,
        'created': 0,
        'hidden': 0,
        'unchanged': 0,
        'errors': [],
        'planned_actions': [],
    }

    for spec in manifest.get('destinations', []):
        name = str(spec['name']).strip()
        norm = normalize_text(name)
        geo_ids = list(dict.fromkeys(str(g) for g in (spec.get('geographic_unit_ids') or [])))
        if len(geo_ids) > MAX_DESTINATION_GEO_UNITS:
            report['errors'].append(
                f'Destination {name!r} has {len(geo_ids)} geographic_unit_ids (> {MAX_DESTINATION_GEO_UNITS} event schema limit)'
            )
            continue
        aliases = [str(a).strip() for a in (spec.get('aliases') or []) if str(a).strip()]
        target = by_id.get(str(spec.get('destination_id') or '')) or by_norm.get(norm)

        if target is None:
            body: dict[str, Any] = {
                'name': name,
                'geographic_unit_ids': geo_ids,
                'aliases': aliases,
                'status': spec.get('status', 'PUBLISHED'),
            }
            report['planned_actions'].append({'op': 'POST', 'path': '/admin/destinations', 'body': body})
            if not dry_run:
                st, created = call('POST', '/admin/destinations', body)
                if st in (200, 201):
                    report['created'] += 1
                else:
                    report['errors'].append(f'POST destination {name!r} failed HTTP {st}: {created}')
            else:
                report['created'] += 1
        else:
            dest_id = str(target.get('destination_id') or target.get('id'))
            current_geos = sorted(str(g) for g in (target.get('geographic_unit_ids') or []))
            current_aliases = sorted(str(a) for a in (target.get('aliases') or []))
            patch_body: dict[str, Any] = {}
            if sorted(geo_ids) != current_geos:
                patch_body['geographic_unit_ids'] = geo_ids
            if aliases and sorted(aliases) != current_aliases:
                patch_body['aliases'] = aliases
            desired_status = spec.get('status')
            if desired_status and desired_status != target.get('status'):
                patch_body['status'] = desired_status

            if not patch_body:
                report['unchanged'] += 1
                continue
            report['planned_actions'].append({'op': 'PATCH', 'path': f'/admin/destinations/{dest_id}', 'body': patch_body})
            if not dry_run:
                st, _ = call('PATCH', f'/admin/destinations/{dest_id}', patch_body, version=int(target.get('version', 1)))
                if st == 200:
                    if patch_body.get('status') == 'HIDDEN':
                        report['hidden'] += 1
                    else:
                        report['preserved_updated'] += 1
                else:
                    report['errors'].append(f'PATCH destination {name!r} failed HTTP {st}')
            else:
                if patch_body.get('status') == 'HIDDEN':
                    report['hidden'] += 1
                else:
                    report['preserved_updated'] += 1

    # Optional E2 hide list (never hard delete).
    for hide_id in manifest.get('hide_destination_ids', []):
        target = by_id.get(str(hide_id))
        if not target:
            report['errors'].append(f'E2 hide target not found: {hide_id}')
            continue
        if target.get('status') == 'INACTIVE':
            report['unchanged'] += 1
            continue
        body = {'status': 'HIDDEN'}
        report['planned_actions'].append({'op': 'PATCH', 'path': f'/admin/destinations/{hide_id}', 'body': body})
        if not dry_run:
            st, _ = call('PATCH', f'/admin/destinations/{hide_id}', body, version=int(target.get('version', 1)))
            if st == 200:
                report['hidden'] += 1
            else:
                report['errors'].append(f'PATCH hide destination {hide_id} failed HTTP {st}')
        else:
            report['hidden'] += 1

    return report


def main() -> int:
    parser = argparse.ArgumentParser(description='Sync tourism destinations safely via Catalog Admin API')
    parser.add_argument('--input', required=True)
    parser.add_argument('--gateway', default='http://127.0.0.1:58080')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--admin-email', default='')
    parser.add_argument('--admin-password', default='')
    args = parser.parse_args()
    manifest = json.loads(Path(args.input).read_text(encoding='utf-8'))
    import requests, uuid
    session = requests.Session()
    token = ''
    if args.admin_email and args.admin_password:
        r = session.post(f'{args.gateway.rstrip("/")}/api/identity/api/v1/auth/login', json={'email': args.admin_email, 'password': args.admin_password}, timeout=25)
        r.raise_for_status()
        token = r.json()['access_token']

    def call(method: str, path: str, body: Any = None, version: int | None = None):
        headers = {'Authorization': f'Bearer {token}'} if token else {}
        if version is not None:
            headers['If-Match'] = f'"{version}"'
        if method in ('POST', 'PATCH', 'PUT'):
            headers['Idempotency-Key'] = str(uuid.uuid4())
        r = session.request(method, f'{args.gateway.rstrip("/")}/api/catalog/api/v1{path}', json=body, headers=headers, timeout=25)
        return r.status_code, (r.json() if r.content else None)

    report = sync_destinations(manifest, call, dry_run=not args.apply)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if report['errors'] else 0


if __name__ == '__main__':
    raise SystemExit(main())
