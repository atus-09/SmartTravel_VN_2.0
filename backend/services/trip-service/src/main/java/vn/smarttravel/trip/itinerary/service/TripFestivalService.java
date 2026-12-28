package vn.smarttravel.trip.itinerary.service;

import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import vn.smarttravel.trip.itinerary.client.CatalogAdapter;
import vn.smarttravel.trip.itinerary.repository.TripFestivalRepository;
import vn.smarttravel.trip.itinerary.repository.TripStore;
import static vn.smarttravel.trip.itinerary.repository.SqlStatements.*;
import static vn.smarttravel.trip.shared.web.ApiValues.*;

/**
 * Matches Catalog festivals against trip destination segments in Asia/Ho_Chi_Minh (Plan 02 Phase 7A).
 * Implements X19 full pagination, P7-2 destination/date recompute, and X3 refresh precedence.
 */
@Service
public class TripFestivalService {
    public static final ZoneId VN_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");

    private final TripStore store;
    private final TripFestivalRepository repo;
    private final CatalogAdapter catalog;
    private final TripService tripService;

    public TripFestivalService(
            TripStore store,
            TripFestivalRepository repo,
            CatalogAdapter catalog,
            TripService tripService) {
        this.store = store;
        this.repo = repo;
        this.catalog = catalog;
        this.tripService = tripService;
    }

    /** Half-open overlap in Vietnam time: [segStart 00:00, (segEnd + 1) 00:00) ∩ [schedStart, schedEnd). */
    public static Instant[] computeOverlap(
            LocalDate segStart, LocalDate segEnd, Instant schedStart, Instant schedEnd) {
        Instant winStart = segStart.atStartOfDay(VN_ZONE).toInstant();
        Instant winEnd = segEnd.plusDays(1).atStartOfDay(VN_ZONE).toInstant();
        Instant from = schedStart.isAfter(winStart) ? schedStart : winStart;
        Instant until = schedEnd.isBefore(winEnd) ? schedEnd : winEnd;
        return from.isBefore(until) ? new Instant[]{from, until} : null;
    }

    public static Instant toInstant(Object raw) {
        if (raw == null) return null;
        if (raw instanceof Timestamp ts) return ts.toInstant();
        if (raw instanceof OffsetDateTime odt) return odt.toInstant();
        if (raw instanceof Instant i) return i;
        try {
            return OffsetDateTime.parse(raw.toString().trim()).toInstant();
        } catch (Exception first) {
            return Instant.parse(raw.toString().trim());
        }
    }

    public static Map<String, Object> buildSnapshot(Map<String, Object> fest, Map<String, Object> sched) {
        var snap = new LinkedHashMap<String, Object>();
        snap.put("festival_id", Objects.toString(fest.getOrDefault("festival_id", fest.get("offering_id")), null));
        snap.put("name", Objects.toString(fest.get("name"), ""));
        snap.put("status", Objects.toString(fest.get("status"), "PUBLISHED"));
        snap.put("place_id", fest.get("place_id") == null ? null : fest.get("place_id").toString());
        snap.put("place_name", fest.get("place_name"));
        snap.put("source_url", fest.get("source_url"));
        snap.put("cancel_reason", fest.get("cancel_reason"));
        snap.put("schedule_id", Objects.toString(sched.get("schedule_id"), null));
        snap.put("starts_at", Objects.toString(sched.get("starts_at"), null));
        snap.put("ends_at", Objects.toString(sched.get("ends_at"), null));
        snap.put("schedule_status", Objects.toString(sched.getOrDefault("status", "ACTIVE"), "ACTIVE"));
        return snap;
    }

    /** Recomputes matches on GET /trips/{tripId}/festivals following X3 precedence. */
    @Transactional
    public Map<String, Object> listForTrip(UUID tripId, UUID user) {
        var trip = store.owner(tripId, user, false);
        long tripVersion = number(trip.get("version"));
        var segments = store.queryForList(SELECT_TRIP_DESTINATIONS_24, tripId);
        boolean catalogUnavailable = false;
        Instant now = Instant.now();

        for (var seg : segments) {
            UUID segId = (UUID) seg.get("trip_destination_id");
            UUID destId = (UUID) seg.get("destination_id");
            LocalDate segStart = date(seg.get("start_date"));
            LocalDate segEnd = date(seg.get("end_date"));

            List<Map<String, Object>> festivals;
            try {
                festivals = catalog.listFestivalsForDestination(destId, segStart, segEnd);
            } catch (ResponseStatusException ex) {
                catalogUnavailable = true;
                continue;
            }

            var keepKeys = new HashSet<String>();
            for (var fest : festivals) {
                UUID festId = id(fest.getOrDefault("festival_id", fest.get("offering_id")));
                long festVer = fest.get("version") == null ? 1L : number(fest.get("version"));
                String conf = Objects.toString(fest.getOrDefault("match_confidence", "CONFIRMED"), "CONFIRMED");
                if (!Set.of("CONFIRMED", "NEEDS_VERIFICATION").contains(conf)) conf = "NEEDS_VERIFICATION";
                if (!(fest.get("schedules") instanceof List<?> schedList)) continue;
                for (Object sObj : schedList) {
                    if (!(sObj instanceof Map<?, ?> rawSched)) continue;
                    @SuppressWarnings("unchecked")
                    var sched = (Map<String, Object>) rawSched;
                    if (!"ACTIVE".equals(Objects.toString(sched.getOrDefault("status", "ACTIVE"), "ACTIVE"))) continue;
                    Instant sStart = toInstant(sched.get("starts_at"));
                    Instant sEnd = toInstant(sched.get("ends_at"));
                    Instant[] overlap = computeOverlap(segStart, segEnd, sStart, sEnd);
                    if (overlap == null) continue;
                    UUID schedId = id(sched.get("schedule_id"));
                    keepKeys.add(festId + ":" + schedId);
                    repo.upsertMatch(
                            tripId, segId, festId, schedId, festVer,
                            overlap[0], overlap[1], conf, "ACTIVE",
                            buildSnapshot(fest, sched));
                }
            }

            // X3 precedence for stored ACTIVE matches missing from the list response:
            var stored = repo.listBySegment(segId);
            for (var row : stored) {
                String key = row.get("festival_id") + ":" + row.get("schedule_id");
                if (keepKeys.contains(key)) continue;
                if (!"ACTIVE".equals(row.get("match_status"))) continue;
                var snap = store.decode(row.get("festival_snapshot"));
                Instant savedEnd = toInstant(snap.get("ends_at"));
                if (savedEnd != null && !savedEnd.isAfter(now)) {
                    // Schedule already ended -> keep existing match_status (P7A-12).
                    continue;
                }
                UUID festId = (UUID) row.get("festival_id");
                UUID schedId = (UUID) row.get("schedule_id");
                Optional<Map<String, Object>> detail;
                try {
                    detail = catalog.getFestival(festId);
                } catch (ResponseStatusException ex) {
                    catalogUnavailable = true;
                    continue;
                }
                if (detail.isEmpty()) {
                    // 404 -> hidden/removed -> STALE keeping added_item_id (P7A-13).
                    repo.updateStatus((UUID) row.get("match_id"), "STALE", null);
                    continue;
                }
                var fest = detail.get();
                boolean festCancelled = "CANCELLED".equals(fest.get("status"));
                boolean schedCancelled = false;
                if (fest.get("schedules") instanceof List<?> sList) {
                    for (Object sObj : sList) {
                        if (sObj instanceof Map<?, ?> m && schedId.toString().equals(Objects.toString(m.get("schedule_id"), ""))) {
                            if ("CANCELLED".equals(m.get("status"))) schedCancelled = true;
                        }
                    }
                }
                if (festCancelled || schedCancelled) {
                    snap.put("status", "CANCELLED");
                    snap.put("cancel_reason", fest.get("cancel_reason"));
                    repo.updateStatus((UUID) row.get("match_id"), "CANCELLED", snap);
                } else {
                    repo.updateStatus((UUID) row.get("match_id"), "STALE", null);
                }
            }
        }

        var visible = repo.listByTrip(tripId).stream()
                .filter(r -> !"STALE".equals(r.get("match_status")))
                .map(r -> toResponse(r, tripVersion))
                .toList();
        return map(
                "items", visible,
                "catalog_unavailable", catalogUnavailable,
                "as_of", Instant.now().toString(),
                "watermark", Math.max(1L, tripVersion));
    }

    @Transactional
    public Map<String, Object> addToItinerary(
            UUID tripId, UUID user, UUID matchId, String version, String key, Map<String, Object> body) {
        var trip = store.owner(tripId, user, true);
        require(key != null && !key.isBlank() && key.length() <= 160, 428, "IDEMPOTENCY_KEY_REQUIRED");
        String bodyHash = TripService.hash(store.encode(body == null ? Map.of() : body));
        String scope = "add-festival:" + tripId + ":" + matchId;
        var records = store.queryForList(SELECT_IDEMPOTENCY_RECORDS_38, scope, user.toString(), key);
        if (!records.isEmpty()) {
            require(bodyHash.equals(records.getFirst().get("request_hash")), 409, "IDEMPOTENCY_CONFLICT");
            return store.decode(records.getFirst().get("response_body"));
        }
        store.expected(trip, version);
        var match = repo.findByTripAndMatchId(tripId, matchId)
                .orElseThrow(() -> new ResponseStatusException(org.springframework.http.HttpStatus.NOT_FOUND, "MATCH_NOT_FOUND"));
        if ("CANCELLED".equals(match.get("match_status")) || "STALE".equals(match.get("match_status"))) {
            throw new ResponseStatusException(org.springframework.http.HttpStatus.UNPROCESSABLE_ENTITY, "FESTIVAL_UNAVAILABLE");
        }
        var snap = store.decode(match.get("festival_snapshot"));
        Object rawPlace = snap.get("place_id");
        require(rawPlace != null && !rawPlace.toString().isBlank(), 422, "FESTIVAL_MISSING_PLACE");
        UUID placeId = id(rawPlace);

        // Re-verify live status against Catalog before inserting.
        UUID festId = (UUID) match.get("festival_id");
        UUID schedId = (UUID) match.get("schedule_id");
        var detail = catalog.getFestival(festId);
        if (detail.isEmpty()) {
            repo.updateStatus(matchId, "STALE", null);
            throw new ResponseStatusException(org.springframework.http.HttpStatus.UNPROCESSABLE_ENTITY, "FESTIVAL_UNAVAILABLE");
        }
        var fest = detail.get();
        if ("CANCELLED".equals(fest.get("status"))) {
            snap.put("status", "CANCELLED");
            snap.put("cancel_reason", fest.get("cancel_reason"));
            repo.updateStatus(matchId, "CANCELLED", snap);
            throw new ResponseStatusException(org.springframework.http.HttpStatus.UNPROCESSABLE_ENTITY, "FESTIVAL_CANCELLED");
        }
        if (fest.get("schedules") instanceof List<?> scheds) {
            for (Object sObj : scheds) {
                if (sObj instanceof Map<?, ?> m && schedId.toString().equals(Objects.toString(m.get("schedule_id"), ""))) {
                    if ("CANCELLED".equals(m.get("status"))) {
                        snap.put("status", "CANCELLED");
                        repo.updateStatus(matchId, "CANCELLED", snap);
                        throw new ResponseStatusException(org.springframework.http.HttpStatus.UNPROCESSABLE_ENTITY, "FESTIVAL_CANCELLED");
                    }
                    Instant endsAt = toInstant(m.get("ends_at"));
                    if (endsAt != null && !endsAt.isAfter(Instant.now())) {
                        throw new ResponseStatusException(org.springframework.http.HttpStatus.UNPROCESSABLE_ENTITY, "FESTIVAL_ENDED");
                    }
                }
            }
        }

        UUID dayId = id(body.get("day_id"));
        long duration = body.containsKey("duration_minutes") && body.get("duration_minutes") != null
                ? number(body.get("duration_minutes")) : 90L;
        String plannedStart = body.containsKey("planned_start") && body.get("planned_start") != null
                ? body.get("planned_start").toString() : null;
        String rawName = Objects.toString(snap.get("name"), "").strip();
        String note = body.containsKey("note") && body.get("note") != null && !body.get("note").toString().isBlank()
                ? body.get("note").toString().strip()
                : (rawName.isEmpty() ? "Lễ hội địa phương" : rawName);
        var itemPayload = new LinkedHashMap<String, Object>();
        itemPayload.put("place_id", placeId.toString());
        itemPayload.put("note", note);
        itemPayload.put("duration_minutes", duration);
        itemPayload.put("planned_start", plannedStart);
        itemPayload.put("activity_type", "VISIT");
        itemPayload.put("locked", false);
        itemPayload.put("recommendation_request_id", null);

        var createdItem = tripService.addItem(tripId, user, dayId, version, key, itemPayload);
        UUID itemId = id(createdItem.get("item_id"));
        repo.setAddedItem(tripId, matchId, itemId);
        store.update(DELETE_IDEMPOTENCY_RECORDS_40, scope, user.toString(), key);
        store.update(INSERT_IDEMPOTENCY_RECORDS_41, scope, user.toString(), key, bodyHash, store.encode(createdItem));
        return createdItem;
    }

    @Transactional
    public Map<String, Object> dismiss(UUID tripId, UUID user, UUID matchId, String version, String key) {
        var trip = store.owner(tripId, user, true);
        require(key != null && !key.isBlank() && key.length() <= 160, 428, "IDEMPOTENCY_KEY_REQUIRED");
        String bodyHash = TripService.hash("{}");
        String scope = "dismiss-festival:" + tripId + ":" + matchId;
        var records = store.queryForList(SELECT_IDEMPOTENCY_RECORDS_38, scope, user.toString(), key);
        if (!records.isEmpty()) {
            require(bodyHash.equals(records.getFirst().get("request_hash")), 409, "IDEMPOTENCY_CONFLICT");
            return store.decode(records.getFirst().get("response_body"));
        }
        store.expected(trip, version);
        repo.findByTripAndMatchId(tripId, matchId)
                .orElseThrow(() -> new ResponseStatusException(org.springframework.http.HttpStatus.NOT_FOUND, "MATCH_NOT_FOUND"));
        repo.setDismissed(tripId, matchId);
        long nextVersion = store.changed(tripId, user, "FESTIVAL_DISMISSED");
        var updated = repo.findByTripAndMatchId(tripId, matchId).orElseThrow();
        var response = toResponse(updated, nextVersion);
        store.update(DELETE_IDEMPOTENCY_RECORDS_40, scope, user.toString(), key);
        store.update(INSERT_IDEMPOTENCY_RECORD_STATUS, scope, user.toString(), key, bodyHash, 200, store.encode(response));
        return response;
    }

    public Map<String, Object> toResponse(Map<String, Object> row, long version) {
        var snap = store.decode(row.get("festival_snapshot"));
        var out = new LinkedHashMap<String, Object>();
        out.put("match_id", row.get("match_id"));
        out.put("trip_id", row.get("trip_id"));
        out.put("trip_destination_id", row.get("trip_destination_id"));
        out.put("destination_name", row.get("destination_name"));
        out.put("festival_id", row.get("festival_id"));
        out.put("schedule_id", row.get("schedule_id"));
        out.put("festival_name", Objects.toString(snap.get("name"), ""));
        out.put("festival_version", row.get("festival_version"));
        out.put("place_id", snap.get("place_id"));
        out.put("place_name", snap.get("place_name"));
        out.put("source_url", snap.get("source_url"));
        out.put("cancel_reason", snap.get("cancel_reason"));
        out.put("matched_from", toInstant(row.get("matched_from")).toString());
        out.put("matched_until", toInstant(row.get("matched_until")).toString());
        out.put("match_confidence", row.get("match_confidence"));
        out.put("match_status", row.get("match_status"));
        out.put("dismissed_at", row.get("dismissed_at") == null ? null : toInstant(row.get("dismissed_at")).toString());
        out.put("added_item_id", row.get("added_item_id"));
        out.put("version", version);
        return out;
    }
}
