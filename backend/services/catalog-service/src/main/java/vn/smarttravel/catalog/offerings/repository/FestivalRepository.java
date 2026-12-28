package vn.smarttravel.catalog.offerings.repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence;
import vn.smarttravel.catalog.offerings.support.FestivalGeoMatcher;
import vn.smarttravel.catalog.places.repository.CatalogRepository;

/** Public queries and admin lifecycle actions for EVENT offerings (Plan 02 Phase 6). */
@Repository
public class FestivalRepository {
    private static final ZoneId VN_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");

    private final JdbcTemplate db;
    private final OfferingRepository offerings;

    public FestivalRepository(JdbcTemplate db, OfferingRepository offerings) {
        this.db = db;
        this.offerings = offerings;
    }

    private static Instant parseDateBound(String raw, boolean exclusiveEnd) {
        if (raw == null || raw.isBlank()) return null;
        try {
            LocalDate date = LocalDate.parse(raw.trim());
            return (exclusiveEnd ? date.plusDays(1) : date).atStartOfDay(VN_ZONE).toInstant();
        } catch (Exception ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid date filter (expected YYYY-MM-DD)");
        }
    }

    private static Instant toInstant(Object value) {
        if (value instanceof Timestamp ts) return ts.toInstant();
        if (value instanceof java.time.OffsetDateTime odt) return odt.toInstant();
        if (value instanceof Instant i) return i;
        return Instant.parse(value.toString());
    }

    private Set<UUID> expandDestinationUnits(UUID destinationId) {
        return new HashSet<>(db.queryForList("""
                WITH RECURSIVE g AS (
                  SELECT geographic_unit_id FROM catalog.destination_geo WHERE destination_id = ?
                  UNION
                  SELECT u.geographic_unit_id FROM catalog.geographic_units u JOIN g ON u.parent_id = g.geographic_unit_id
                )
                SELECT geographic_unit_id FROM g
                """, UUID.class, destinationId));
    }

    private Set<UUID> expandGeoUnits(UUID geographicUnitId) {
        return new HashSet<>(db.queryForList("""
                WITH RECURSIVE g AS (
                  SELECT geographic_unit_id FROM catalog.geographic_units WHERE geographic_unit_id = ?
                  UNION
                  SELECT u.geographic_unit_id FROM catalog.geographic_units u JOIN g ON u.parent_id = g.geographic_unit_id
                )
                SELECT geographic_unit_id FROM g
                """, UUID.class, geographicUnitId));
    }

    public List<Map<String, Object>> listPublic(
            UUID placeIdFilter, UUID destinationId, UUID geographicUnitId, String fromStr, String toStr) {
        Instant windowStart = parseDateBound(fromStr, false);
        Instant windowEnd = parseDateBound(toStr, true);
        if (windowStart != null && windowEnd != null && !windowStart.isBefore(windowEnd)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "from must not be after to");
        }
        Set<UUID> targetUnits = null;
        if (destinationId != null) {
            targetUnits = expandDestinationUnits(destinationId);
            if (targetUnits.isEmpty()) return List.of();
        } else if (geographicUnitId != null) {
            targetUnits = expandGeoUnits(geographicUnitId);
            if (targetUnits.isEmpty()) return List.of();
        }

        var rows = db.queryForList("""
                SELECT o.*,
                       p.name_vi AS place_name,
                       p.geographic_unit_id AS place_geo_unit_id,
                       d.name_vi AS destination_name
                FROM catalog.offerings o
                LEFT JOIN catalog.places p ON p.place_id = o.place_id
                LEFT JOIN catalog.destinations d ON d.destination_id = o.destination_id
                WHERE o.item_type = 'EVENT'
                  AND o.status = 'PUBLISHED'
                  AND (?::uuid IS NULL OR o.place_id = ?::uuid)
                  AND (o.place_id IS NULL OR p.status = 'PUBLISHED')
                  AND (o.destination_id IS NULL OR d.status = 'PUBLISHED')
                ORDER BY o.offering_id
                """, placeIdFilter, placeIdFilter);
        if (rows.isEmpty()) return List.of();

        UUID[] ids = rows.stream().map(r -> (UUID) r.get("offering_id")).toArray(UUID[]::new);
        var schedulesByOffering = new HashMap<UUID, List<Map<String, Object>>>();
        for (var s : CatalogRepository.queryUuidArray(db, """
                SELECT schedule_id, offering_id, starts_at, ends_at, timezone, status, cancel_reason, cancelled_at
                FROM catalog.offering_schedules
                WHERE offering_id = ANY(?)
                ORDER BY offering_id, starts_at, schedule_id
                """, ids)) {
            UUID oid = (UUID) s.remove("offering_id");
            schedulesByOffering.computeIfAbsent(oid, k -> new ArrayList<>()).add(s);
        }

        var destUnitCache = new HashMap<UUID, Set<UUID>>();
        Instant now = Instant.now();
        var result = new ArrayList<Map<String, Object>>();
        var sortStarts = new HashMap<UUID, Instant>();
        for (var row : rows) {
            UUID oid = (UUID) row.get("offering_id");
            var allScheds = schedulesByOffering.getOrDefault(oid, List.of());
            var matchingActive = new ArrayList<Map<String, Object>>();
            Instant earliest = null;
            for (var s : allScheds) {
                if (!"ACTIVE".equals(s.get("status"))) continue;
                Instant startsAt = toInstant(s.get("starts_at"));
                Instant endsAt = toInstant(s.get("ends_at"));
                if (!endsAt.isAfter(now)) continue;
                if (windowStart != null && !endsAt.isAfter(windowStart)) continue;
                if (windowEnd != null && !startsAt.isBefore(windowEnd)) continue;
                matchingActive.add(s);
                if (earliest == null || startsAt.isBefore(earliest)) earliest = startsAt;
            }
            if (matchingActive.isEmpty()) continue;

            String confidence = FestivalGeoMatcher.CONFIRMED;
            if (targetUnits != null) {
                UUID placeGeo = (UUID) row.get("place_geo_unit_id");
                Set<UUID> destUnits = Set.of();
                if (placeGeo == null && row.get("destination_id") instanceof UUID fDestId) {
                    destUnits = destUnitCache.computeIfAbsent(fDestId, this::expandDestinationUnits);
                }
                confidence = FestivalGeoMatcher.match(placeGeo, destUnits, targetUnits);
                if (confidence == null) continue;
            }
            row.put("schedules", matchingActive);
            row.put("match_confidence", confidence);
            sortStarts.put(oid, earliest);
            result.add(row);
        }
        result.sort(Comparator
                .comparing((Map<String, Object> r) -> sortStarts.get((UUID) r.get("offering_id")))
                .thenComparing(r -> r.get("offering_id").toString()));
        return result;
    }

    /** Public detail (P6-2): PUBLISHED -> full, CANCELLED -> compact cancel view, DRAFT/HIDDEN/ARCHIVED -> 404. */
    public Map<String, Object> getPublic(UUID festivalId) {
        var rows = db.queryForList("""
                SELECT o.*,
                       p.name_vi AS place_name,
                       d.name_vi AS destination_name
                FROM catalog.offerings o
                LEFT JOIN catalog.places p ON p.place_id = o.place_id
                LEFT JOIN catalog.destinations d ON d.destination_id = o.destination_id
                WHERE o.offering_id = ?
                  AND o.item_type = 'EVENT'
                  AND o.status IN ('PUBLISHED', 'CANCELLED')
                """, festivalId);
        if (rows.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Festival not found");
        }
        var row = rows.getFirst();
        row.put("schedules", db.queryForList("""
                SELECT schedule_id, starts_at, ends_at, timezone, status, cancel_reason, cancelled_at
                FROM catalog.offering_schedules
                WHERE offering_id = ?
                ORDER BY starts_at, schedule_id
                """, festivalId));
        return row;
    }

    @Transactional
    public Map<String, Object> cancelFestival(UUID festivalId, long version, String reason) {
        UserMutationFence.acquireAuthenticated(db);
        String cleanReason = CatalogRepository.normalizeNullableText(reason);
        if (cleanReason == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Cancel reason is required");
        }
        var exists = db.queryForList(
                "SELECT status, place_id, destination_id FROM catalog.offerings WHERE offering_id = ? AND item_type = 'EVENT' FOR UPDATE",
                festivalId);
        if (exists.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Festival not found");
        }
        var oldRow = exists.getFirst();
        String oldStatus = Objects.toString(oldRow.get("status"), "");
        List<String> prevDestIds = Set.of("PUBLISHED", "CANCELLED").contains(oldStatus)
                ? offerings.matchedDestinationIds((UUID) oldRow.get("place_id"), (UUID) oldRow.get("destination_id"))
                : List.of();
        int updated = db.update("""
                UPDATE catalog.offerings
                SET status = 'CANCELLED', cancel_reason = ?, cancelled_at = COALESCE(cancelled_at, now()),
                    is_primary = false, version = version + 1, updated_at = now()
                WHERE offering_id = ? AND version = ?
                """, cleanReason, festivalId, version);
        if (updated == 0) throw new ResponseStatusException(HttpStatus.CONFLICT, "Version conflict");
        offerings.emitFestivalChanged(festivalId, "CANCELLED", prevDestIds, false);
        return offerings.get(festivalId, false);
    }

    @Transactional
    public Map<String, Object> cancelSchedule(UUID festivalId, UUID scheduleId, long version, String reason) {
        UserMutationFence.acquireAuthenticated(db);
        String cleanReason = CatalogRepository.normalizeNullableText(reason);
        if (cleanReason == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Cancel reason is required");
        }
        var exists = db.queryForList(
                "SELECT status, place_id, destination_id FROM catalog.offerings WHERE offering_id = ? AND item_type = 'EVENT' FOR UPDATE",
                festivalId);
        if (exists.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Festival not found");
        }
        var oldRow = exists.getFirst();
        String oldStatus = Objects.toString(oldRow.get("status"), "");
        boolean wasVisible = Set.of("PUBLISHED", "CANCELLED").contains(oldStatus);
        List<String> prevDestIds = wasVisible
                ? offerings.matchedDestinationIds((UUID) oldRow.get("place_id"), (UUID) oldRow.get("destination_id"))
                : List.of();
        int bumped = db.update(
                "UPDATE catalog.offerings SET version = version + 1, updated_at = now() WHERE offering_id = ? AND version = ?",
                festivalId, version);
        if (bumped == 0) throw new ResponseStatusException(HttpStatus.CONFLICT, "Version conflict");
        int cancelled = db.update("""
                UPDATE catalog.offering_schedules
                SET status = 'CANCELLED', cancel_reason = ?, cancelled_at = now()
                WHERE offering_id = ? AND schedule_id = ? AND status = 'ACTIVE'
                """, cleanReason, festivalId, scheduleId);
        if (cancelled == 0) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "ACTIVE schedule not found for festival");
        }
        if (wasVisible) {
            offerings.emitFestivalChanged(festivalId, "UPDATED", prevDestIds, false);
        }
        return offerings.get(festivalId, false);
    }

    @Transactional
    public Map<String, Object> cloneNextYear(UUID festivalId, UUID actor) {
        UserMutationFence.acquire(db, actor);
        var rows = db.queryForList(
                "SELECT * FROM catalog.offerings WHERE offering_id = ? AND item_type = 'EVENT'",
                festivalId);
        if (rows.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Festival not found");
        }
        var src = rows.getFirst();
        UUID nextId = UUID.randomUUID();
        db.update("""
                INSERT INTO catalog.offerings(
                  offering_id, place_id, destination_id, item_type, name_vi, name_en, description,
                  price_min, price_max, price_unit, price_status,
                  price_source_url, price_source_note, price_verified_at,
                  source_url, verified_at, lunar_note, cancel_reason, cancelled_at,
                  is_primary, currency, status, version
                ) VALUES (?, ?, ?, 'EVENT', ?, ?, ?, ?, ?, ?, 'UNKNOWN', NULL, NULL, NULL, NULL, NULL, ?, NULL, NULL, false, ?, 'DRAFT', 1)
                """,
                nextId, src.get("place_id"), src.get("destination_id"),
                src.get("name_vi"), src.get("name_en"), src.get("description"),
                src.get("price_min"), src.get("price_max"), src.get("price_unit"),
                src.get("lunar_note"), src.get("currency"));
        return offerings.get(nextId, false);
    }
}
