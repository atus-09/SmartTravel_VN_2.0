"""Idempotent Vietnam administrative unit importer (Plan 02 Phase 2 - A2).

Normalizes legacy province codes (HN->01, DNG->48, HCM->79) and valid_from <= 2025-07-01
before creating WARD units (special zones such as Côn Đảo / Phú Quốc stored at level=WARD).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any
import unicodedata

LEGACY_PROVINCE_CODE_MAP: dict[str, str] = {
    'HN': '01',
    'DNG': '48',
    'HCM': '79',
    'CT': '92',
    'AG': '91',
}

DEFAULT_EFFECTIVE_DATE = '2025-07-01'
MAX_PROVINCE_GEO_UNITS = 256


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
        status, data = call('GET', suffix)
        if status != 200 or not isinstance(data, dict):
            raise RuntimeError(f'GET {suffix} failed with HTTP {status}: {data}')
        items.extend(data.get('items') or [])
        nxt = data.get('next_cursor')
        if not nxt or nxt in seen:
            break
        seen.add(nxt)
        cursor = nxt
    return items


def sync_admin_units(
    manifest: dict[str, Any],
    call,
    dry_run: bool = True,
) -> dict[str, Any]:
    """Synchronize province codes/valid_from and WARD records idempotently via Catalog Admin API."""
    existing = read_all(call, '/admin/geographic-units')
    report: dict[str, Any] = {
        'dry_run': dry_run,
        'provinces_patched': 0,
        'provinces_unchanged': 0,
        'wards_created': 0,
        'wards_patched': 0,
        'wards_unchanged': 0,
        'errors': [],
        'planned_actions': [],
    }

    country_by_code = {
        str(g.get('code') or '').strip().upper(): g
        for g in existing if g.get('level') == 'COUNTRY'
    }
    country_by_name = {
        normalize_text(str(g.get('name') or '')): g
        for g in existing if g.get('level') == 'COUNTRY'
    }
    default_country = country_by_code.get('VN') or country_by_name.get(normalize_text('Việt Nam'))

    provinces = [g for g in existing if g.get('level') == 'PROVINCE']
    wards_by_parent_code: dict[tuple[str, str], dict[str, Any]] = {}
    wards_by_parent_name: dict[tuple[str, str], dict[str, Any]] = {}
    for g in existing:
        if g.get('level') != 'WARD' or not g.get('parent_id'):
            continue
        pid = str(g['parent_id'])
        if g.get('code'):
            wards_by_parent_code[(pid, str(g['code']).strip().upper())] = g
        wards_by_parent_name[(pid, normalize_text(str(g.get('name') or '')))] = g

    for p_spec in manifest.get('provinces', []):
        official_code = str(p_spec['code']).strip().upper()
        official_code = LEGACY_PROVINCE_CODE_MAP.get(official_code, official_code)
        eff_date = str(p_spec.get('valid_from') or DEFAULT_EFFECTIVE_DATE)
        p_name = str(p_spec['name']).strip()
        p_aliases = [str(a).strip() for a in (p_spec.get('aliases') or []) if str(a).strip()]
        match_names = {normalize_text(p_name)} | {normalize_text(a) for a in p_aliases}

        target_prov = next(
            (
                g for g in provinces
                if LEGACY_PROVINCE_CODE_MAP.get(str(g.get('code') or '').strip().upper(), str(g.get('code') or '').strip().upper()) == official_code
            ),
            None,
        )
        if target_prov is None:
            target_prov = next(
                (g for g in provinces if normalize_text(str(g.get('name') or '')) in match_names),
                None,
            )
        if target_prov is None:
            report['errors'].append(f'Missing province for code={official_code} name={p_name}')
            continue

        prov_id = str(target_prov.get('id') or target_prov.get('geographic_unit_id'))
        existing_ward_keys = {
            (str(g.get('code') or '').strip().upper(), normalize_text(str(g.get('name') or '')))
            for g in existing
            if g.get('level') == 'WARD' and str(g.get('parent_id') or '') == prov_id
        }
        existing_ward_codes = {c for c, _ in existing_ward_keys if c}
        existing_ward_names = {n for _, n in existing_ward_keys if n}
        new_wards = 0
        for w_spec in p_spec.get('wards', []):
            wc = str(w_spec['code']).strip().upper()
            wn = normalize_text(str(w_spec['name']))
            if wc not in existing_ward_codes and wn not in existing_ward_names:
                new_wards += 1
                existing_ward_codes.add(wc)
                existing_ward_names.add(wn)
        total_prov_units = 1 + len(existing_ward_keys) + new_wards
        report.setdefault('province_unit_counts', {})[official_code] = total_prov_units
        if total_prov_units > MAX_PROVINCE_GEO_UNITS:
            report['errors'].append(
                f'Province {official_code} ({p_name}) has {total_prov_units} units (> {MAX_PROVINCE_GEO_UNITS} limit, R1/P8-01); refusing import'
            )
            continue

        patch_body: dict[str, Any] = {}
        current_code = str(target_prov.get('code') or '').strip().upper()
        if current_code != official_code:
            patch_body['code'] = official_code
        current_from = target_prov.get('valid_from')
        if not current_from or str(current_from) > eff_date:
            patch_body['valid_from'] = eff_date
        existing_aliases = {normalize_text(str(a)) for a in (target_prov.get('aliases') or [])}
        missing_aliases = [a for a in p_aliases if normalize_text(a) not in existing_aliases]
        if missing_aliases:
            patch_body['aliases'] = list(dict.fromkeys([*(target_prov.get('aliases') or []), *missing_aliases]))

        if patch_body:
            report['planned_actions'].append({'op': 'PATCH', 'path': f'/admin/geographic-units/{prov_id}', 'body': patch_body})
            if not dry_run:
                st, updated = call('PATCH', f'/admin/geographic-units/{prov_id}', patch_body, version=int(target_prov.get('version', 1)))
                if st == 200 and isinstance(updated, dict):
                    target_prov.update(updated)
                    report['provinces_patched'] += 1
                else:
                    report['errors'].append(f'PATCH province {official_code} failed HTTP {st}: {updated}')
                    continue
            else:
                report['provinces_patched'] += 1
        else:
            report['provinces_unchanged'] += 1

        for w_spec in p_spec.get('wards', []):
            w_code = str(w_spec['code']).strip().upper()
            w_name = str(w_spec['name']).strip()
            w_eff = str(w_spec.get('valid_from') or eff_date)
            w_aliases = [str(a).strip() for a in (w_spec.get('aliases') or []) if str(a).strip()]
            # Special zones (Côn Đảo, Phú Quốc) are strictly stored as level=WARD.
            w_level = 'WARD'
            found = wards_by_parent_code.get((prov_id, w_code)) or wards_by_parent_name.get((prov_id, normalize_text(w_name)))
            if found is None:
                body: dict[str, Any] = {
                    'name': w_name,
                    'code': w_code,
                    'level': w_level,
                    'parent_id': prov_id,
                    'valid_from': w_eff,
                    'status': 'ACTIVE',
                    'aliases': w_aliases,
                }
                report['planned_actions'].append({'op': 'POST', 'path': '/admin/geographic-units', 'body': body})
                if not dry_run:
                    st, created = call('POST', '/admin/geographic-units', body)
                    if st in (200, 201) and isinstance(created, dict):
                        cid = str(created.get('id') or created.get('geographic_unit_id'))
                        wards_by_parent_code[(prov_id, w_code)] = created
                        wards_by_parent_name[(prov_id, normalize_text(w_name))] = created
                        report['wards_created'] += 1
                        if not cid:
                            report['errors'].append(f'Created ward missing id: {w_code}')
                    else:
                        report['errors'].append(f'POST ward {w_code} failed HTTP {st}: {created}')
                else:
                    report['wards_created'] += 1
            else:
                wid = str(found.get('id') or found.get('geographic_unit_id'))
                w_patch: dict[str, Any] = {}
                if str(found.get('code') or '').strip().upper() != w_code:
                    w_patch['code'] = w_code
                f_aliases = {normalize_text(str(a)) for a in (found.get('aliases') or [])}
                add_aliases = [a for a in w_aliases if normalize_text(a) not in f_aliases]
                if add_aliases:
                    w_patch['aliases'] = list(dict.fromkeys([*(found.get('aliases') or []), *add_aliases]))
                if w_patch:
                    report['planned_actions'].append({'op': 'PATCH', 'path': f'/admin/geographic-units/{wid}', 'body': w_patch})
                    if not dry_run:
                        st, updated = call('PATCH', f'/admin/geographic-units/{wid}', w_patch, version=int(found.get('version', 1)))
                        if st == 200 and isinstance(updated, dict):
                            found.update(updated)
                            report['wards_patched'] += 1
                        else:
                            report['errors'].append(f'PATCH ward {w_code} failed HTTP {st}: {updated}')
                    else:
                        report['wards_patched'] += 1
                else:
                    report['wards_unchanged'] += 1

    if default_country is None and report['dry_run']:
        report['warnings'] = ['Country VN not found in existing units; verify before apply.']
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description='Import normalized Vietnam provinces/wards idempotently via Catalog Admin API')
    parser.add_argument('--input', required=True, help='JSON manifest of provinces and wards')
    parser.add_argument('--gateway', default='http://127.0.0.1:58080')
    parser.add_argument('--report', default='')
    parser.add_argument('--apply', action='store_true', help='Send write calls (default is dry-run)')
    parser.add_argument('--admin-email', default='')
    parser.add_argument('--admin-password', default='')
    args = parser.parse_args()

    manifest = json.loads(Path(args.input).read_text(encoding='utf-8'))
    import requests  # lazy import so unit tests run without network stack

    session = requests.Session()
    token = ''
    if args.admin_email and args.admin_password:
        resp = session.post(
            f'{args.gateway.rstrip("/")}/api/identity/api/v1/auth/login',
            json={'email': args.admin_email, 'password': args.admin_password},
            timeout=25,
        )
        resp.raise_for_status()
        token = resp.json()['access_token']

    def call(method: str, path: str, body: Any = None, version: int | None = None) -> tuple[int, Any]:
        headers = {'Authorization': f'Bearer {token}'} if token else {}
        if version is not None:
            headers['If-Match'] = f'"{version}"'
        if method in ('POST', 'PATCH', 'PUT'):
            import uuid
            headers['Idempotency-Key'] = str(uuid.uuid4())
        resp = session.request(method, f'{args.gateway.rstrip("/")}/api/catalog/api/v1{path}', json=body, headers=headers, timeout=25)
        try:
            payload = resp.json() if resp.content else None
        except Exception:
            payload = resp.text
        return resp.status_code, payload

    report = sync_admin_units(manifest, call, dry_run=not args.apply)
    out = json.dumps(report, ensure_ascii=False, indent=2)
    if args.report:
        Path(args.report).parent.mkdir(parents=True, exist_ok=True)
        Path(args.report).write_text(out, encoding='utf-8')
    print(out)
    return 1 if report['errors'] else 0


if __name__ == '__main__':
    raise SystemExit(main())
