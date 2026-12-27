package vn.smarttravel.catalog.offerings.support;

import java.util.Set;
import java.util.UUID;

/** Pure geographic match rule for festivals (Plan 02 Phase 6, R7 / P6-1). */
public final class FestivalGeoMatcher {
    public static final String CONFIRMED = "CONFIRMED";
    public static final String NEEDS_VERIFICATION = "NEEDS_VERIFICATION";

    private FestivalGeoMatcher() {}

    /**
     * Classifies how reliably a festival's anchor matches a target destination's expanded geographic unit set.
     *
     * @param placeGeoUnitId     geographic_unit_id of the festival's place_id, or null if destination-only
     * @param festivalDestGeoIds expanded geographic units of the festival's destination_id (used when placeGeoUnitId is null)
     * @param targetGeoIds       expanded geographic units of the queried/trip destination
     * @return CONFIRMED, NEEDS_VERIFICATION, or null if disjoint
     */
    public static String match(UUID placeGeoUnitId, Set<UUID> festivalDestGeoIds, Set<UUID> targetGeoIds) {
        if (targetGeoIds == null || targetGeoIds.isEmpty()) {
            return null;
        }
        if (placeGeoUnitId != null) {
            return targetGeoIds.contains(placeGeoUnitId) ? CONFIRMED : null;
        }
        if (festivalDestGeoIds == null || festivalDestGeoIds.isEmpty()) {
            return null;
        }
        if (targetGeoIds.containsAll(festivalDestGeoIds)) {
            return CONFIRMED;
        }
        for (UUID unit : festivalDestGeoIds) {
            if (targetGeoIds.contains(unit)) {
                return NEEDS_VERIFICATION;
            }
        }
        return null;
    }
}
