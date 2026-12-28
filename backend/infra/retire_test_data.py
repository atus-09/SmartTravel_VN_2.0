"""Soft-retire leaked test geographic units, destinations and tags (Plan 02 Phase 2 - E3, X6).

Never hard deletes rows; calls Admin API to transition status to RETIRED/ARCHIVED or active=false.
"""
from __future__ import annotations

import re
from typing import Any

TEST_PATTERN = re.compile(r'^(Integration\b|P0\d[\s_-]|synthetic\b)', re.IGNORECASE)


def find_test_candidates(
    geo_units: list[dict[str, Any]],
    destinations: list[dict[str, Any]],
    tags: list[dict[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    return {
        'geographic_units': [g for g in geo_units if TEST_PATTERN.search(str(g.get('name') or '')) and g.get('status') != 'RETIRED'],
        'destinations': [d for d in destinations if TEST_PATTERN.search(str(d.get('name') or '')) and d.get('status') not in ('INACTIVE', 'ARCHIVED')],
        'tags': [t for t in tags if TEST_PATTERN.search(str(t.get('name') or '')) and t.get('active', True)],
    }


def retire_test_data(candidates: dict[str, list[dict[str, Any]]], call, dry_run: bool = True) -> dict[str, Any]:
    report: dict[str, Any] = {'dry_run': dry_run, 'actions': [], 'retired': 0, 'errors': []}
    plan = [
        ('geographic-units', candidates.get('geographic_units', []), 'id', {'status': 'RETIRED'}),
        ('destinations', candidates.get('destinations', []), 'destination_id', {'status': 'ARCHIVED'}),
        ('tags', candidates.get('tags', []), 'id', {'active': False}),
    ]
    for kind, rows, id_key, body in plan:
        for row in rows:
            rid = str(row.get(id_key) or row.get('id'))
            action = {'method': 'PATCH', 'path': f'/admin/{kind}/{rid}', 'body': body}
            report['actions'].append(action)
            if dry_run:
                report['retired'] += 1
                continue
            st, _ = call('PATCH', action['path'], body, version=int(row.get('version', 1)))
            if st == 200:
                report['retired'] += 1
            else:
                report['errors'].append(f'{action["path"]} failed HTTP {st}')
    return report
