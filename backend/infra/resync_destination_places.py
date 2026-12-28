"""Re-emit place events for places in modified destination wards (Plan 02 Phase 2 - A3)."""
from __future__ import annotations

from typing import Any


def resync_places_for_wards(ward_ids: set[str], places: list[dict[str, Any]], call, dry_run: bool = True) -> dict[str, Any]:
    targets = [p for p in places if str(p.get('geographic_unit_id') or '') in ward_ids]
    touched = 0
    errors: list[str] = []
    for place in targets:
        pid = str(place['place_id'])
        if dry_run:
            touched += 1
            continue
        # No-op semantic field update preserving geographic_unit_id to emit catalog.place.upserted.v1.
        st, _ = call('PATCH', f'/admin/places/{pid}', {'geographic_unit_id': place['geographic_unit_id']}, version=int(place['version']))
        if st == 200:
            touched += 1
        else:
            errors.append(f'Resync PATCH place {pid} failed HTTP {st}')
    return {'dry_run': dry_run, 'matched': len(targets), 'touched': touched, 'errors': errors}
