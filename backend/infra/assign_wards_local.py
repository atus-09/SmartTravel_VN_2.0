"""Assign places to WARD units from local PostGIS ST_Covers evaluation (Plan 02 Phase 2 - A3, R3, R4).

Production never stores boundary polygons and never receives direct SQL updates.
This script classifies each place into the 4 required review buckets and optionally
applies approved assignments via PATCH /admin/places/{id} with If-Match while saving
a batch rollback backup JSON under .local/.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any
import uuid


def classify_ward_match(place: dict[str, Any], matching_wards: list[dict[str, Any]], manually_approved_ids: set[str]) -> dict[str, Any]:
    place_id = str(place.get('place_id'))
    current_geo_id = str(place.get('geographic_unit_id') or '')
    if place_id in manually_approved_ids:
        return {'place_id': place_id, 'decision': 'SKIP_MANUAL_APPROVED', 'proposed_ward_id': current_geo_id, 'reason': 'Previously manually approved'}
    if place.get('latitude') is None or place.get('longitude') is None:
        return {'place_id': place_id, 'decision': 'KEEP_CURRENT_WITH_REASON', 'proposed_ward_id': current_geo_id, 'reason': 'Missing coordinates'}
    if len(matching_wards) == 1:
        ward = matching_wards[0]
        if str(ward.get('province_id') or '') != str(place.get('province_id') or '') and place.get('province_id') is not None:
            return {'place_id': place_id, 'decision': 'KEEP_CURRENT_WITH_REASON', 'proposed_ward_id': current_geo_id, 'reason': 'Province mismatch'}
        return {
            'place_id': place_id,
            'decision': 'PROPOSE_ASSIGN',
            'previous_geo_id': current_geo_id,
            'proposed_ward_id': str(ward['ward_id']),
            'reason': 'Unique ST_Covers match within province',
        }
    if len(matching_wards) > 1:
        return {
            'place_id': place_id,
            'decision': 'MANUAL_REVIEW_BOUNDARY',
            'proposed_ward_id': current_geo_id,
            'candidate_ward_ids': [str(w['ward_id']) for w in matching_wards],
            'reason': f'Multiple overlapping ward matches ({len(matching_wards)})',
        }
    return {'place_id': place_id, 'decision': 'KEEP_CURRENT_WITH_REASON', 'proposed_ward_id': current_geo_id, 'reason': 'No matching ward polygon in province'}


def apply_ward_assignments(
    decisions: list[dict[str, Any]],
    call,
    backup_path: Path,
    dry_run: bool = True,
    batch_id: str | None = None,
) -> dict[str, Any]:
    batch = batch_id or str(uuid.uuid4())
    applied: list[dict[str, Any]] = []
    errors: list[str] = []

    for row in decisions:
        if row.get('decision') != 'PROPOSE_ASSIGN':
            continue
        place_id = row['place_id']
        st, current = call('GET', f'/admin/places/{place_id}')
        if st != 200 or not isinstance(current, dict):
            errors.append(f'GET place {place_id} failed HTTP {st}')
            continue
        prev_geo = current.get('geographic_unit_id')
        new_geo = row['proposed_ward_id']
        if str(prev_geo or '') == str(new_geo):
            continue
        if dry_run:
            applied.append({'place_id': place_id, 'previous_geo_id': prev_geo, 'new_geo_id': new_geo, 'dry_run': True})
            continue
        st, updated = call('PATCH', f'/admin/places/{place_id}', {'geographic_unit_id': new_geo}, version=int(current['version']))
        if st == 200 and isinstance(updated, dict):
            applied.append({'place_id': place_id, 'previous_geo_id': prev_geo, 'new_geo_id': new_geo, 'new_version': updated.get('version')})
        else:
            errors.append(f'PATCH place {place_id} failed HTTP {st}: {updated}')

    backup = {'batch_id': batch, 'dry_run': dry_run, 'applied': applied, 'errors': errors}
    if not dry_run:
        backup_path.parent.mkdir(parents=True, exist_ok=True)
        backup_path.write_text(json.dumps(backup, ensure_ascii=False, indent=2), encoding='utf-8')
    return backup


def rollback_ward_assignments(backup_path: Path, call) -> dict[str, Any]:
    data = json.loads(backup_path.read_text(encoding='utf-8'))
    reverted = 0
    errors: list[str] = []
    for entry in data.get('applied', []):
        place_id = entry['place_id']
        prev_geo = entry['previous_geo_id']
        st, current = call('GET', f'/admin/places/{place_id}')
        if st != 200 or not isinstance(current, dict):
            errors.append(f'Rollback GET {place_id} failed HTTP {st}')
            continue
        st, _ = call('PATCH', f'/admin/places/{place_id}', {'geographic_unit_id': prev_geo}, version=int(current['version']))
        if st == 200:
            reverted += 1
        else:
            errors.append(f'Rollback PATCH {place_id} failed HTTP {st}')
    return {'batch_id': data.get('batch_id'), 'reverted': reverted, 'errors': errors}
