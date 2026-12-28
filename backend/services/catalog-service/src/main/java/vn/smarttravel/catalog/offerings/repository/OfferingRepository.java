package vn.smarttravel.catalog.offerings.repository;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.*;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence;
import vn.smarttravel.catalog.places.repository.CatalogRepository;

/** Manages catalog offerings and EVENT festivals with stable schedule_ids (Plan 02 Phase 6, P6-3, X10). */
@Repository
public class OfferingRepository {
    private static final Set<String> VALID_TYPES = Set.of("SERVICE", "TOUR", "EVENT", "ACTIVITY", "EXPERIENCE");
    private static final Set<String> VALID_STATUSES = Set.of("DRAFT", "PUBLISHED", "HIDDEN", "ARCHIVED", "CANCELLED");

    private final JdbcTemplate db;
    private final CatalogRepository events;

    public OfferingRepository(JdbcTemplate db, CatalogRepository events) {
        this.db = db;
        this.events = events;
    }

    private UUID optional(Object value) {
        if (value == null) return null;
        String text = value.toString().trim();
        if (text.isEmpty()) return null;
        try {
            return UUID.fromString(text);
        } catch (IllegalArgumentException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid UUID");
        }
    }

    static String normalizeHttpUrl(Object raw, String field) {
        String text = CatalogRepository.normalizeNullableText(raw);
        if (text == null) return null;
        if (text.length() > 1024 || !(text.startsWith("https://") || text.startsWith("http://"))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, field + " must use http or https");
        }
        return text;
    }

    private static Timestamp parseScheduleTimestamp(Object raw, String field) {
        if (raw == null || raw.toString().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, field + " is required");
        }
        String text = raw.toString().trim();
        try {
            return Timestamp.from(OffsetDateTime.parse(text).toInstant());
        } catch (Exception first) {
            try {
                return Timestamp.from(Instant.parse(text));
            } catch (Exception second) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid timestamp for " + field);
            }
        }
    }

    private static String parseTimezone(Object raw) {
        String timezone = raw == null || raw.toString().isBlank() ? "Asia/Ho_Chi_Minh" : raw.toString().trim();
        try {
            ZoneId.of(timezone);
        } catch (Exception ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid timezone");
        }
        return timezone;
    }

    private void attachSchedulesBatch(List<Map<String, Object>> rows) {
        if (rows.isEmpty()) return;
        var byId = new LinkedHashMap<UUID, Map<String, Object>>();
        for (var row : rows) {
            row.put("schedules", new ArrayList<Map<String, Object>>());
            byId.put((UUID) row.get("offering_id"), row);
        }
        UUID[] ids = byId.keySet().toArray(UUID[]::new);
        for (var s : CatalogRepository.queryUuidArray(db, """
                SELECT schedule_id, offering_id, starts_at, ends_at, timezone, status, cancel_reason, cancelled_at
                FROM catalog.offering_schedules
                WHERE offering_id = ANY(?)
                ORDER BY offering_id, starts_at, schedule_id
                """, ids)) {
            UUID offeringId = (UUID) s.remove("offering_id");
            @SuppressWarnings("unchecked")
            var list = (List<Map<String, Object>>) byId.get(offeringId).get("schedules");
            list.add(s);
        }
    }

    public List<Map<String, Object>> list(UUID place, boolean publicOnly) {
        var rows = db.queryForList(
                "SELECT o.* FROM catalog.offerings o WHERE (?::uuid IS NULL OR o.place_id=?::uuid) "
                        + "AND (?=false OR (o.status='PUBLISHED' "
                        + "AND (o.place_id IS NULL OR EXISTS(SELECT 1 FROM catalog.places p WHERE p.place_id=o.place_id AND p.status='PUBLISHED')) "
                        + "AND (o.destination_id IS NULL OR EXISTS(SELECT 1 FROM catalog.destinations d WHERE d.destination_id=o.destination_id AND d.status='PUBLISHED')))) "
                        + "ORDER BY offering_id",
                place, place, publicOnly);
        attachSchedulesBatch(rows);
        return rows;
    }

    public Map<String, Object> get(UUID id, boolean publicOnly) {
        var rows = db.queryForList(
                "SELECT * FROM catalog.offerings WHERE offering_id=? AND (?=false OR status='PUBLISHED')",
                id, publicOnly);
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        var row = rows.getFirst();
        row.put("schedules", db.queryForList("""
                SELECT schedule_id, starts_at, ends_at, timezone, status, cancel_reason, cancelled_at
                FROM catalog.offering_schedules
                WHERE offering_id = ?
                ORDER BY starts_at, schedule_id
                """, id));
        return row;
    }

    private void anchors(UUID place, UUID destination) {
        if (place == null && destination == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Offering anchor required");
        }
        if (place != null) events.place(place, false);
        if (destination != null) {
            Integer destCount = db.queryForObject(
                    "SELECT count(*) FROM catalog.destinations WHERE destination_id=?", Integer.class, destination);
            if (destCount == null || destCount == 0) {
                throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Destination unavailable");
            }
        }
        if (destination != null && place != null) {
            Integer matches = db.queryForObject("""
                    WITH RECURSIVE g AS (
                      SELECT geographic_unit_id FROM catalog.destination_geo WHERE destination_id=?
                      UNION
                      SELECT u.geographic_unit_id FROM catalog.geographic_units u JOIN g ON u.parent_id=g.geographic_unit_id
                    )
                    SELECT count(*) FROM catalog.places
                    WHERE place_id=? AND geographic_unit_id IN (SELECT geographic_unit_id FROM g)
                    """, Integer.class, destination, place);
            if (matches == null || matches == 0) {
                throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "Inconsistent offering scope");
            }
        }
    }

    @Transactional
    public Map<String, Object> create(Map<String, Object> body, UUID actor) {
        UserMutationFence.acquire(db, actor);
        UUID id = UUID.randomUUID();
        UUID place = optional(body.get("place_id"));
        UUID destination = optional(body.get("destination_id"));
        anchors(place, destination);
        String type = Objects.toString(body.getOrDefault("item_type", body.get("type")), "");
        if (!VALID_TYPES.contains(type)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid offering type");
        String name = Objects.toString(body.getOrDefault("name_vi", body.get("name")), "").trim();
        if (name.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Name required");

        BigDecimal priceMin = CatalogRepository.parsePriceAmount(body.containsKey("price_min") ? body.get("price_min") : body.get("price"));
        BigDecimal priceMax = CatalogRepository.parsePriceAmount(body.get("price_max"));
        String priceUnit = CatalogRepository.normalizeNullableText(body.get("price_unit"));
        String priceStatus = Objects.toString(body.getOrDefault("price_status", "UNKNOWN"), "UNKNOWN");
        String currency = Objects.toString(body.getOrDefault("currency", "VND"), "VND");
        String priceSourceUrl = CatalogRepository.normalizeNullableText(body.get("price_source_url"));
        String priceSourceNote = CatalogRepository.normalizeNullableText(body.get("price_source_note"));
        Timestamp priceVerifiedAt = CatalogRepository.parseVerifiedAt(body.get("price_verified_at"));
        String sourceUrl = normalizeHttpUrl(body.get("source_url"), "source_url");
        Timestamp verifiedAt = CatalogRepository.parseVerifiedAt(body.get("verified_at"));
        String lunarNote = CatalogRepository.normalizeNullableText(body.get("lunar_note"));
        String cancelReason = CatalogRepository.normalizeNullableText(body.get("cancel_reason"));
        boolean isPrimary = Boolean.TRUE.equals(body.get("is_primary"));
        String initialStatus = Objects.toString(body.getOrDefault("status", "DRAFT"), "DRAFT");
        if (!VALID_STATUSES.contains(initialStatus)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid status");
        }
        if ("CANCELLED".equals(initialStatus) && cancelReason == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "cancel_reason required when cancelling");
        }
        CatalogRepository.validatePricingState(priceMin, priceMax, priceUnit, priceStatus, currency, priceSourceUrl, priceSourceNote, priceVerifiedAt);
        if (isPrimary && (!"PUBLISHED".equals(initialStatus) || "EVENT".equals(type))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "is_primary requires PUBLISHED non-EVENT offering");
        }
        db.update("""
                INSERT INTO catalog.offerings(
                  offering_id, place_id, destination_id, item_type, name_vi, description,
                  price_min, price_max, price_unit, price_status, price_source_url, price_source_note, price_verified_at,
                  source_url, verified_at, lunar_note, cancel_reason, cancelled_at,
                  is_primary, currency
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, false, ?)
                """,
                id, place, destination, type, name, body.get("description"),
                priceMin, priceMax, priceUnit, priceStatus, priceSourceUrl, priceSourceNote, priceVerifiedAt,
                sourceUrl, verifiedAt, lunarNote, cancelReason, "CANCELLED".equals(initialStatus) ? Timestamp.from(Instant.now()) : null,
                currency);
        syncSchedules(id, body, true);
        if (body.containsKey("status")) {
            status(id, 1, initialStatus);
        }
        if (isPrimary && place != null) {
            db.update("UPDATE catalog.offerings SET is_primary=false WHERE place_id=? AND offering_id<>? AND is_primary=true", place, id);
            db.update("UPDATE catalog.offerings SET is_primary=true WHERE offering_id=?", id);
        }
        var created = get(id, false);
        if ("EVENT".equals(type) && Set.of("PUBLISHED", "CANCELLED").contains(initialStatus)) {
            emitFestivalChanged(id, initialStatus, List.of(), false);
        }
        if (place != null && ("PUBLISHED".equals(initialStatus) || isPrimary)) {
            events.syncPrimaryOfferingPricing(place, isPrimary ? created : null);
        }
        return created;
    }

    private Set<UUID> expandUnitsForDestination(UUID destinationId) {
        return new HashSet<>(db.queryForList("""
                WITH RECURSIVE g AS (
                  SELECT geographic_unit_id FROM catalog.destination_geo WHERE destination_id = ?
                  UNION
                  SELECT u.geographic_unit_id FROM catalog.geographic_units u JOIN g ON u.parent_id = g.geographic_unit_id
                )
                SELECT geographic_unit_id FROM g
                """, UUID.class, destinationId));
    }

    List<Map<String, Object>> matchPublishedDestinations(UUID placeId, UUID festivalDestId) {
        UUID placeGeo = null;
        if (placeId != null) {
            var geoRows = db.queryForList("SELECT geographic_unit_id FROM catalog.places WHERE place_id = ?", UUID.class, placeId);
            if (!geoRows.isEmpty()) placeGeo = geoRows.getFirst();
        }
        Set<UUID> festDestUnits = (placeGeo == null && festivalDestId != null) ? expandUnitsForDestination(festivalDestId) : Set.of();
        var destIds = db.queryForList("SELECT destination_id FROM catalog.destinations WHERE status = 'PUBLISHED' ORDER BY destination_id", UUID.class);
        var matched = new ArrayList<Map<String, Object>>();
        for (UUID did : destIds) {
            String conf = vn.smarttravel.catalog.offerings.support.FestivalGeoMatcher.match(placeGeo, festDestUnits, expandUnitsForDestination(did));
            if (conf != null) {
                matched.add(Map.of("destination_id", did.toString(), "match_confidence", conf));
            }
        }
        return matched;
    }

    List<String> matchedDestinationIds(UUID placeId, UUID festivalDestId) {
        return matchPublishedDestinations(placeId, festivalDestId).stream()
                .map(m -> Objects.toString(m.get("destination_id")))
                .toList();
    }

    /** Emits self-contained catalog.festival.changed.v1 outbox event (Plan 02 Phase 7B PR 2, X2, X7). */
    void emitFestivalChanged(UUID offeringId, String changeKind, List<String> previousDestIds, boolean clearCurrentDestinations) {
        var rows = db.queryForList("""
                SELECT o.*, p.name_vi AS place_name
                FROM catalog.offerings o
                LEFT JOIN catalog.places p ON p.place_id = o.place_id
                WHERE o.offering_id = ? AND o.item_type = 'EVENT'
                """, offeringId);
        if (rows.isEmpty()) return;
        var row = rows.getFirst();
        UUID placeId = (UUID) row.get("place_id");
        UUID destId = (UUID) row.get("destination_id");
        long version = ((Number) row.get("version")).longValue();
        String rawStatus = Objects.toString(row.get("status"), "HIDDEN");
        String eventStatus = "DRAFT".equals(rawStatus) ? "HIDDEN" : rawStatus;

        var schedRows = db.queryForList("""
                SELECT schedule_id, starts_at, ends_at, status
                FROM catalog.offering_schedules
                WHERE offering_id = ?
                ORDER BY starts_at, schedule_id
                """, offeringId);
        var schedules = new ArrayList<Map<String, Object>>(schedRows.size());
        for (var s : schedRows) {
            var entry = new LinkedHashMap<String, Object>();
            entry.put("schedule_id", s.get("schedule_id").toString());
            entry.put("starts_at", ((Timestamp) s.get("starts_at")).toInstant().toString());
            entry.put("ends_at", ((Timestamp) s.get("ends_at")).toInstant().toString());
            entry.put("status", Objects.toString(s.get("status"), "ACTIVE"));
            schedules.add(entry);
        }

        var currentDests = clearCurrentDestinations ? List.<Map<String, Object>>of() : matchPublishedDestinations(placeId, destId);
        String name = Objects.toString(row.get("name_vi"), "").trim();
        var payload = new LinkedHashMap<String, Object>();
        payload.put("festival_id", offeringId.toString());
        payload.put("version", version);
        payload.put("change_kind", changeKind);
        payload.put("name", name.isEmpty() ? "Lễ hội địa phương" : name);
        payload.put("status", eventStatus);
        payload.put("cancel_reason", row.get("cancel_reason"));
        payload.put("place_id", placeId == null ? null : placeId.toString());
        payload.put("place_name", row.get("place_name"));
        payload.put("schedules", schedules);
        payload.put("previous_destination_ids", previousDestIds == null ? List.of() : previousDestIds);
        payload.put("current_destinations", currentDests);
        events.emit("catalog.festival.changed.v1", offeringId, version, payload);
    }

    private record ScheduleEntry(UUID existingId, Timestamp startsAt, Timestamp endsAt, String timezone) {}

    /**
     * Preserves existing schedule_ids (P6-3, X10):
     * - Absent `schedules` key => leaves all schedules untouched.
     * - Present `schedules` key => must contain EVERY existing ACTIVE schedule_id (else 422);
     *   CANCELLED rows remain untouched; entries without schedule_id are inserted as new ACTIVE rows.
     */
    private void syncSchedules(UUID id, Map<String, Object> body, boolean isCreate) {
        if (!body.containsKey("schedules")) return;
        Object rawList = body.get("schedules");
        if (!(rawList instanceof List<?> incoming)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "schedules must be an array");
        }
        var existingRows = isCreate
                ? List.<Map<String, Object>>of()
                : db.queryForList("SELECT schedule_id, status FROM catalog.offering_schedules WHERE offering_id = ? FOR UPDATE", id);
        var activeIds = new HashSet<UUID>();
        var cancelledIds = new HashSet<UUID>();
        for (var row : existingRows) {
            UUID sid = (UUID) row.get("schedule_id");
            if ("CANCELLED".equals(row.get("status"))) cancelledIds.add(sid);
            else activeIds.add(sid);
        }

        var parsed = new ArrayList<ScheduleEntry>(incoming.size());
        var seenActive = new HashSet<UUID>();
        for (Object value : incoming) {
            if (!(value instanceof Map<?, ?> rawMap)) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid schedule entry");
            }
            UUID sid = optional(rawMap.get("schedule_id"));
            Timestamp startsAt = parseScheduleTimestamp(rawMap.get("starts_at"), "starts_at");
            Timestamp endsAt = parseScheduleTimestamp(rawMap.get("ends_at"), "ends_at");
            if (!endsAt.after(startsAt)) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "ends_at must be after starts_at");
            }
            String timezone = parseTimezone(rawMap.get("timezone"));
            if (sid != null) {
                if (cancelledIds.contains(sid)) {
                    throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "Cannot modify cancelled schedule");
                }
                if (!activeIds.contains(sid)) {
                    throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "Unknown schedule_id for offering");
                }
                if (!seenActive.add(sid)) {
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Duplicate schedule_id in request");
                }
            }
            parsed.add(new ScheduleEntry(sid, startsAt, endsAt, timezone));
        }
        if (!seenActive.equals(activeIds)) {
            throw new ResponseStatusException(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "Missing ACTIVE schedule_id; use the cancel schedule endpoint to cancel a schedule");
        }
        try {
            for (var entry : parsed) {
                if (entry.existingId() != null) {
                    db.update("""
                            UPDATE catalog.offering_schedules
                            SET starts_at = ?, ends_at = ?, timezone = ?
                            WHERE schedule_id = ? AND offering_id = ? AND status = 'ACTIVE'
                            """, entry.startsAt(), entry.endsAt(), entry.timezone(), entry.existingId(), id);
                } else {
                    db.update("""
                            INSERT INTO catalog.offering_schedules(schedule_id, offering_id, starts_at, ends_at, timezone, status)
                            VALUES (?, ?, ?, ?, ?, 'ACTIVE')
                            """, UUID.randomUUID(), id, entry.startsAt(), entry.endsAt(), entry.timezone());
                }
            }
        } catch (DuplicateKeyException ex) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Duplicate ACTIVE schedule start time");
        }
    }

    private void publishable(UUID id, String status) {
        if (!"PUBLISHED".equals(status)) return;
        var row = get(id, false);
        if ("EVENT".equals(row.get("item_type"))) {
            @SuppressWarnings("unchecked")
            var scheds = (List<Map<String, Object>>) row.get("schedules");
            boolean hasActive = scheds.stream().anyMatch(s -> "ACTIVE".equals(s.get("status")));
            if (!hasActive) {
                throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "Event requires at least one ACTIVE schedule");
            }
            String sourceUrl = CatalogRepository.normalizeNullableText(row.get("source_url"));
            if (sourceUrl == null || !(sourceUrl.startsWith("https://") || sourceUrl.startsWith("http://"))) {
                throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "Event requires verified source_url before publishing");
            }
        }
        if (row.get("place_id") != null) {
            if ("EVENT".equals(row.get("item_type"))) {
                var p = events.place((UUID) row.get("place_id"), false);
                if (!"PUBLISHED".equals(p.get("status"))) {
                    throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "Place unpublished");
                }
            } else {
                events.place((UUID) row.get("place_id"), true);
            }
        }
        if (row.get("destination_id") != null
                && db.queryForObject(
                        "SELECT count(*) FROM catalog.destinations WHERE destination_id=? AND status='PUBLISHED'",
                        Integer.class, row.get("destination_id")) == 0) {
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "Destination unpublished");
        }
    }

    @Transactional
    public Map<String, Object> update(UUID id, long version, Map<String, Object> body) {
        UserMutationFence.acquireAuthenticated(db);
        var row = get(id, false);
        String oldType = Objects.toString(row.get("item_type"), "");
        String oldStatus = Objects.toString(row.get("status"), "DRAFT");
        UUID oldPlace = (UUID) row.get("place_id");
        UUID oldDestination = (UUID) row.get("destination_id");
        boolean wasVisibleEvent = "EVENT".equals(oldType) && Set.of("PUBLISHED", "CANCELLED").contains(oldStatus);
        List<String> prevDestIds = wasVisibleEvent ? matchedDestinationIds(oldPlace, oldDestination) : List.of();
        UUID place = body.containsKey("place_id") ? optional(body.get("place_id")) : oldPlace;
        UUID destination = body.containsKey("destination_id") ? optional(body.get("destination_id")) : oldDestination;
        anchors(place, destination);

        String type = Objects.toString(body.getOrDefault("type", body.getOrDefault("item_type", row.get("item_type"))));
        if (!VALID_TYPES.contains(type)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid offering type");
        String nextStatus = Objects.toString(body.containsKey("status") && body.get("status") != null ? body.get("status") : row.get("status"));
        if (!VALID_STATUSES.contains(nextStatus)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid status");
        String currency = Objects.toString(body.containsKey("currency") && body.get("currency") != null ? body.get("currency") : row.get("currency"));

        boolean hasMinKey = body.containsKey("price_min") || body.containsKey("price");
        BigDecimal priceMin = hasMinKey
                ? CatalogRepository.parsePriceAmount(body.containsKey("price_min") ? body.get("price_min") : body.get("price"))
                : CatalogRepository.parsePriceAmount(row.get("price_min"));
        BigDecimal priceMax = body.containsKey("price_max")
                ? CatalogRepository.parsePriceAmount(body.get("price_max"))
                : CatalogRepository.parsePriceAmount(row.get("price_max"));
        String priceUnit = body.containsKey("price_unit")
                ? CatalogRepository.normalizeNullableText(body.get("price_unit"))
                : CatalogRepository.normalizeNullableText(row.get("price_unit"));
        String priceSourceUrl = body.containsKey("price_source_url")
                ? CatalogRepository.normalizeNullableText(body.get("price_source_url"))
                : CatalogRepository.normalizeNullableText(row.get("price_source_url"));
        String priceSourceNote = body.containsKey("price_source_note")
                ? CatalogRepository.normalizeNullableText(body.get("price_source_note"))
                : CatalogRepository.normalizeNullableText(row.get("price_source_note"));
        Timestamp priceVerifiedAt = body.containsKey("price_verified_at")
                ? CatalogRepository.parseVerifiedAt(body.get("price_verified_at"))
                : CatalogRepository.parseVerifiedAt(row.get("price_verified_at"));
        String priceStatus = body.containsKey("price_status")
                ? Objects.toString(body.get("price_status"), "UNKNOWN")
                : Objects.toString(row.get("price_status"), "UNKNOWN");
        if (priceMin == null && priceMax == null && !body.containsKey("price_status")) priceStatus = "UNKNOWN";
        CatalogRepository.validatePricingState(priceMin, priceMax, priceUnit, priceStatus, currency, priceSourceUrl, priceSourceNote, priceVerifiedAt);

        String description = body.containsKey("description")
                ? (body.get("description") == null ? null : body.get("description").toString())
                : (row.get("description") == null ? null : row.get("description").toString());
        String sourceUrl = body.containsKey("source_url")
                ? normalizeHttpUrl(body.get("source_url"), "source_url")
                : CatalogRepository.normalizeNullableText(row.get("source_url"));
        Timestamp verifiedAt = body.containsKey("verified_at")
                ? CatalogRepository.parseVerifiedAt(body.get("verified_at"))
                : CatalogRepository.parseVerifiedAt(row.get("verified_at"));
        String lunarNote = body.containsKey("lunar_note")
                ? CatalogRepository.normalizeNullableText(body.get("lunar_note"))
                : CatalogRepository.normalizeNullableText(row.get("lunar_note"));
        String cancelReason = body.containsKey("cancel_reason")
                ? CatalogRepository.normalizeNullableText(body.get("cancel_reason"))
                : (body.containsKey("reason")
                        ? CatalogRepository.normalizeNullableText(body.get("reason"))
                        : CatalogRepository.normalizeNullableText(row.get("cancel_reason")));
        Timestamp cancelledAt = CatalogRepository.parseVerifiedAt(row.get("cancelled_at"));
        if ("CANCELLED".equals(nextStatus)) {
            if (cancelReason == null) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "cancel_reason required when cancelling");
            }
            if (cancelledAt == null) cancelledAt = Timestamp.from(Instant.now());
        }

        boolean requestedPrimary = body.containsKey("is_primary") ? Boolean.TRUE.equals(body.get("is_primary")) : Boolean.TRUE.equals(row.get("is_primary"));
        if (body.containsKey("is_primary") && Boolean.TRUE.equals(body.get("is_primary")) && (!"PUBLISHED".equals(nextStatus) || "EVENT".equals(type))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "is_primary requires PUBLISHED non-EVENT offering");
        }
        boolean nextPrimary = requestedPrimary && "PUBLISHED".equals(nextStatus) && !"EVENT".equals(type);
        if (nextPrimary && place != null) {
            db.update("UPDATE catalog.offerings SET is_primary=false WHERE place_id=? AND offering_id<>? AND is_primary=true", place, id);
        }
        int updatedRows = db.update("""
                UPDATE catalog.offerings
                SET place_id=?, destination_id=?, item_type=?, currency=?,
                    name_vi=coalesce(?, name_vi), description=?,
                    price_min=?, price_max=?, price_unit=?, price_status=?,
                    price_source_url=?, price_source_note=?, price_verified_at=?,
                    source_url=?, verified_at=?, lunar_note=?,
                    cancel_reason=?, cancelled_at=?,
                    is_primary=?, status=?, version=version+1, updated_at=now()
                WHERE offering_id=? AND version=?
                """,
                place, destination, type, currency,
                body.getOrDefault("name_vi", body.get("name")), description,
                priceMin, priceMax, priceUnit, priceStatus,
                priceSourceUrl, priceSourceNote, priceVerifiedAt,
                sourceUrl, verifiedAt, lunarNote,
                cancelReason, cancelledAt,
                nextPrimary, nextStatus, id, version);
        if (updatedRows == 0) throw new ResponseStatusException(HttpStatus.CONFLICT, "Version conflict");
        syncSchedules(id, body, false);
        publishable(id, nextStatus);
        var updated = get(id, false);
        if ("EVENT".equals(type) || wasVisibleEvent) {
            if ("PUBLISHED".equals(nextStatus)) {
                emitFestivalChanged(id, "PUBLISHED".equals(oldStatus) ? "UPDATED" : "PUBLISHED", prevDestIds, false);
            } else if ("CANCELLED".equals(nextStatus)) {
                emitFestivalChanged(id, "CANCELLED", prevDestIds, false);
            } else if (wasVisibleEvent) {
                emitFestivalChanged(id, "ARCHIVED".equals(nextStatus) ? "ARCHIVED" : "HIDDEN", prevDestIds, true);
            }
        }
        if (oldPlace != null && !oldPlace.equals(place)) events.syncPrimaryOfferingPricing(oldPlace, null);
        if (place != null) events.syncPrimaryOfferingPricing(place, nextPrimary ? updated : null);
        return updated;
    }

    private void status(UUID id, long version, String status) {
        publishable(id, status);
        db.update("UPDATE catalog.offerings SET status=? WHERE offering_id=? AND version=?", status, id, version);
    }

    @Transactional
    public void archive(UUID id, long version) {
        UserMutationFence.acquireAuthenticated(db);
        update(id, version, Map.of("status", "ARCHIVED"));
    }
}
