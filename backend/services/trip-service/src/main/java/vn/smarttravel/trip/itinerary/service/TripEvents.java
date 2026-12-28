package vn.smarttravel.trip.itinerary.service;
import vn.smarttravel.trip.itinerary.repository.TripFestivalRepository;
import vn.smarttravel.trip.itinerary.repository.TripStore;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import static vn.smarttravel.trip.itinerary.repository.SqlStatements.*;
import static vn.smarttravel.trip.shared.web.ApiValues.*;

@Service
public class TripEvents {
    private static final Set<String> SUPPORTED_EVENTS = Set.of(
        "catalog.destination.changed.v1",
        "catalog.place.upserted.v1",
        "catalog.place.visibility-changed.v1",
        "catalog.festival.changed.v1",
        "identity.user.status-changed.v1",
        "identity.user.deletion-requested.v1");

    private final TripStore s;
    private final TripFestivalRepository festivals;
    public TripEvents(TripStore s, TripFestivalRepository festivals){this.s=s;this.festivals=festivals;}
    private void destination(Map<String,Object> payload){
        s.lockDestinations();
        UUID destination=id(payload.get("destination_id"));String status=Objects.toString(payload.get("status"),"");long version=number(payload.get("version"));
        require(Set.of("ACTIVE","INACTIVE").contains(status)&&version>0,422,"INVALID_DESTINATION_STATUS");
        s.queryForObject(FINAL_REVIEW_SQL_1,Object.class,"trip-destination:"+destination);
        int changed=s.update(FINAL_REVIEW_SQL_2,destination,status,version);
        if(changed==0)return;
        var trips=s.queryForList(FINAL_REVIEW_SQL_3,destination);
        for(var trip:trips)s.changed((UUID)trip.get("trip_id"),(UUID)trip.get("user_id"),"DESTINATION_CHANGED");
    }

    private static int notifPriority(String kind) {
        return switch (kind) {
            case "CANCELLED_ADDED_ITEM" -> 3;
            case "UPDATED" -> 2;
            default -> 1;
        };
    }

    private static boolean sameInstant(Object rawA, Instant b) {
        Instant a = TripFestivalService.toInstant(rawA);
        return Objects.equals(a, b);
    }

    @SuppressWarnings("unchecked")
    private void queueNotif(
            Map<UUID, Map<String, Object>> pending,
            UUID tripId, UUID userId, long tripVersion, UUID festivalId, long festivalVersion,
            String kind, String destName, String festName, Instant from, Instant until) {
        var existing = pending.get(tripId);
        if (existing != null && notifPriority(Objects.toString(existing.get("notification_kind"), "")) >= notifPriority(kind)) {
            return;
        }
        String safeDest = (destName == null || destName.isBlank()) ? "điểm đến" : destName.strip();
        String safeFest = (festName == null || festName.isBlank()) ? "Lễ hội địa phương" : festName.strip();
        UUID sourceEventId = UUID.nameUUIDFromBytes(
                ("trip-festival:" + tripId + ":" + festivalId + ":" + festivalVersion + ":" + kind)
                        .getBytes(StandardCharsets.UTF_8));
        var payload = new LinkedHashMap<String, Object>();
        payload.put("trip_id", tripId.toString());
        payload.put("user_id", userId.toString());
        payload.put("festival_id", festivalId.toString());
        payload.put("festival_version", festivalVersion);
        payload.put("notification_kind", kind);
        payload.put("source_event_id", sourceEventId.toString());
        payload.put("destination_name", safeDest);
        payload.put("festival_name", safeFest);
        payload.put("matched_from", from.toString());
        payload.put("matched_until", until.toString());
        payload.put("_trip_version", Math.max(1L, tripVersion));
        pending.put(tripId, payload);
    }

    /** Processes catalog.festival.changed.v1 (X2, P7-1, P7-3, P7-5, E5) without calling Catalog. */
    @SuppressWarnings("unchecked")
    private void festivalChanged(Map<String, Object> p) {
        UUID festId = id(p.get("festival_id"));
        long version = number(p.get("version"));
        String status = Objects.toString(p.get("status"), "");
        require(Set.of("PUBLISHED", "CANCELLED", "HIDDEN", "ARCHIVED").contains(status) && version > 0, 422, "INVALID_FESTIVAL_EVENT");
        String name = Objects.toString(p.get("name"), "Lễ hội địa phương");
        Object cancelReason = p.get("cancel_reason");
        String placeIdStr = p.get("place_id") == null ? null : p.get("place_id").toString();
        String placeName = p.get("place_name") == null ? null : p.get("place_name").toString();

        var currentDestConf = new LinkedHashMap<UUID, String>();
        if (p.get("current_destinations") instanceof List<?> curList) {
            for (Object item : curList) {
                if (item instanceof Map<?, ?> m) {
                    UUID did = id(m.get("destination_id"));
                    String conf = Objects.toString(m.get("match_confidence"), "NEEDS_VERIFICATION");
                    if (!Set.of("CONFIRMED", "NEEDS_VERIFICATION").contains(conf)) conf = "NEEDS_VERIFICATION";
                    currentDestConf.put(did, conf);
                }
            }
        }
        var allDestIds = new LinkedHashSet<UUID>(currentDestConf.keySet());
        if (p.get("previous_destination_ids") instanceof List<?> prevList) {
            for (Object item : prevList) allDestIds.add(id(item));
        }
        var schedules = p.get("schedules") instanceof List<?> sl ? (List<Map<String, Object>>) sl : List.<Map<String, Object>>of();

        LocalDate todayVn = LocalDate.now(TripFestivalService.VN_ZONE);
        Instant now = Instant.now();

        // Gather all active segments touching previous ∪ current destinations AND any existing match rows for this festival.
        var segmentsById = new LinkedHashMap<UUID, Map<String, Object>>();
        for (var seg : festivals.findActiveSegmentsForDestinations(allDestIds, todayVn)) {
            segmentsById.put((UUID) seg.get("trip_destination_id"), seg);
        }
        for (var row : festivals.findActiveMatchesForFestival(festId, todayVn)) {
            UUID segId = (UUID) row.get("trip_destination_id");
            segmentsById.computeIfAbsent(segId, k -> map(
                    "trip_destination_id", segId,
                    "trip_id", row.get("trip_id"),
                    "destination_id", row.get("destination_id"),
                    "destination_name", row.get("destination_name"),
                    "start_date", row.get("start_date"),
                    "end_date", row.get("end_date"),
                    "user_id", row.get("user_id"),
                    "trip_version", row.get("trip_version")));
        }

        var festSnapBase = new LinkedHashMap<String, Object>();
        festSnapBase.put("festival_id", festId.toString());
        festSnapBase.put("name", name);
        festSnapBase.put("status", status);
        festSnapBase.put("place_id", placeIdStr);
        festSnapBase.put("place_name", placeName);
        festSnapBase.put("cancel_reason", cancelReason);

        var pendingNotifs = new LinkedHashMap<UUID, Map<String, Object>>();
        for (var seg : segmentsById.values()) {
            UUID segId = (UUID) seg.get("trip_destination_id");
            UUID tripId = (UUID) seg.get("trip_id");
            UUID destId = (UUID) seg.get("destination_id");
            UUID userId = (UUID) seg.get("user_id");
            long tripVersion = number(seg.get("trip_version"));
            String destName = Objects.toString(seg.get("destination_name"), "");
            LocalDate segStart = date(seg.get("start_date"));
            LocalDate segEnd = date(seg.get("end_date"));

            var existingBySched = new LinkedHashMap<UUID, Map<String, Object>>();
            for (var row : festivals.listBySegment(segId)) {
                if (festId.equals(row.get("festival_id"))) {
                    existingBySched.put((UUID) row.get("schedule_id"), row);
                }
            }

            if ("HIDDEN".equals(status) || "ARCHIVED".equals(status) || !currentDestConf.containsKey(destId)) {
                // Hidden/archived or destination no longer matches -> STALE, keep added_item_id, 0 notifications (X2, P7B-11).
                for (var row : existingBySched.values()) {
                    if (number(row.get("festival_version")) > version) continue; // P7B-07
                    var oldSnap = s.decode(row.get("festival_snapshot"));
                    Instant savedEnd = TripFestivalService.toInstant(oldSnap.get("ends_at"));
                    if (savedEnd != null && !savedEnd.isAfter(now)) continue; // X3
                    if (!"STALE".equals(row.get("match_status")) || number(row.get("festival_version")) < version) {
                        var nextSnap = new LinkedHashMap<>(oldSnap);
                        nextSnap.put("status", status);
                        nextSnap.put("name", name);
                        nextSnap.put("cancel_reason", cancelReason);
                        festivals.updateStatusAndVersion((UUID) row.get("match_id"), "STALE", version, nextSnap);
                    }
                }
                continue;
            }

            if ("CANCELLED".equals(status)) {
                for (var row : existingBySched.values()) {
                    if (number(row.get("festival_version")) > version) continue; // P7B-07
                    var oldSnap = s.decode(row.get("festival_snapshot"));
                    Instant savedEnd = TripFestivalService.toInstant(oldSnap.get("ends_at"));
                    if (savedEnd != null && !savedEnd.isAfter(now)) continue; // X3
                    var nextSnap = new LinkedHashMap<>(oldSnap);
                    nextSnap.put("status", "CANCELLED");
                    nextSnap.put("name", name);
                    nextSnap.put("cancel_reason", cancelReason);
                    nextSnap.put("place_id", placeIdStr);
                    nextSnap.put("place_name", placeName);
                    festivals.updateStatusAndVersion((UUID) row.get("match_id"), "CANCELLED", version, nextSnap);
                    // P7-1 & P7B-05: keep added_item_id intact and notify CANCELLED_ADDED_ITEM once.
                    if (row.get("added_item_id") != null && version > number(row.get("last_notified_version"))) {
                        queueNotif(pendingNotifs, tripId, userId, tripVersion, festId, version,
                                "CANCELLED_ADDED_ITEM", destName, name,
                                TripFestivalService.toInstant(row.get("matched_from")),
                                TripFestivalService.toInstant(row.get("matched_until")));
                    }
                }
                continue;
            }

            // PUBLISHED: self-compare dates, venue, and status instead of trusting change_kind (P7-5).
            String conf = currentDestConf.get(destId);
            var activeKeys = new HashSet<UUID>();
            for (var sched : schedules) {
                UUID schedId = id(sched.get("schedule_id"));
                String schedStatus = Objects.toString(sched.getOrDefault("status", "ACTIVE"), "ACTIVE");
                var existing = existingBySched.get(schedId);
                if (existing != null && number(existing.get("festival_version")) > version) continue; // P7B-07

                if (!"ACTIVE".equals(schedStatus)) {
                    if (existing != null) {
                        var oldSnap = s.decode(existing.get("festival_snapshot"));
                        Instant savedEnd = TripFestivalService.toInstant(oldSnap.get("ends_at"));
                        if (savedEnd != null && !savedEnd.isAfter(now)) continue; // X3
                        var nextSnap = new LinkedHashMap<>(oldSnap);
                        nextSnap.put("schedule_status", "CANCELLED");
                        nextSnap.put("status", "CANCELLED");
                        nextSnap.put("cancel_reason", cancelReason);
                        festivals.updateStatusAndVersion((UUID) existing.get("match_id"), "CANCELLED", version, nextSnap);
                        if (existing.get("added_item_id") != null && version > number(existing.get("last_notified_version"))) {
                            queueNotif(pendingNotifs, tripId, userId, tripVersion, festId, version,
                                    "CANCELLED_ADDED_ITEM", destName, name,
                                    TripFestivalService.toInstant(existing.get("matched_from")),
                                    TripFestivalService.toInstant(existing.get("matched_until")));
                        }
                    }
                    continue;
                }

                Instant sStart = TripFestivalService.toInstant(sched.get("starts_at"));
                Instant sEnd = TripFestivalService.toInstant(sched.get("ends_at"));
                if (sStart == null || sEnd == null) continue;
                Instant[] overlap = TripFestivalService.computeOverlap(segStart, segEnd, sStart, sEnd);
                if (overlap == null) continue;
                activeKeys.add(schedId);
                var snap = TripFestivalService.buildSnapshot(festSnapBase, sched);

                if (existing == null) {
                    // First-time match from event for an existing trip (X2, P7B-10, E5).
                    festivals.upsertMatch(tripId, segId, festId, schedId, version, overlap[0], overlap[1], conf, "ACTIVE", snap);
                    queueNotif(pendingNotifs, tripId, userId, tripVersion, festId, version,
                            "MATCHED", destName, name, overlap[0], overlap[1]);
                } else {
                    var oldSnap = s.decode(existing.get("festival_snapshot"));
                    boolean datesChanged = !sameInstant(oldSnap.get("starts_at"), sStart) || !sameInstant(oldSnap.get("ends_at"), sEnd);
                    boolean placeChanged = !Objects.equals(oldSnap.get("place_id"), placeIdStr) || !Objects.equals(oldSnap.get("place_name"), placeName);
                    boolean statusChanged = !"ACTIVE".equals(existing.get("match_status"));
                    boolean material = datesChanged || placeChanged || statusChanged;
                    boolean dismissed = existing.get("dismissed_at") != null;
                    long lastNotified = number(existing.get("last_notified_version"));
                    festivals.upsertMatch(tripId, segId, festId, schedId, version, overlap[0], overlap[1], conf, "ACTIVE", snap);
                    // Suppress typo/image edits (P7B-02) and dismissed rows unless date/place changed materially (P7B-04).
                    if (material && (!dismissed || datesChanged || placeChanged) && version > lastNotified) {
                        queueNotif(pendingNotifs, tripId, userId, tripVersion, festId, version,
                                "UPDATED", destName, name, overlap[0], overlap[1]);
                    }
                }
            }

            // Any previously ACTIVE schedule no longer in activeKeys -> STALE keeping added_item_id (skip ended).
            for (var entry : existingBySched.entrySet()) {
                if (activeKeys.contains(entry.getKey())) continue;
                var row = entry.getValue();
                if (number(row.get("festival_version")) > version) continue; // P7B-07
                var oldSnap = s.decode(row.get("festival_snapshot"));
                Instant savedEnd = TripFestivalService.toInstant(oldSnap.get("ends_at"));
                if (savedEnd != null && !savedEnd.isAfter(now)) continue; // X3
                if ("ACTIVE".equals(row.get("match_status"))) {
                    festivals.updateStatusAndVersion((UUID) row.get("match_id"), "STALE", version, oldSnap);
                }
            }
        }

        // Emit at most 1 coalesced outbox notification event per trip (P7-3).
        for (var entry : pendingNotifs.entrySet()) {
            UUID tripId = entry.getKey();
            var payload = entry.getValue();
            long aggVer = number(payload.remove("_trip_version"));
            s.event(tripId, aggVer, "trip.festival.notification.requested.v1", payload);
            festivals.updateLastNotifiedVersionForTripFestival(tripId, festId, version);
        }
    }

    @Transactional
    public void consume(Map<String,Object>event){String type=Objects.toString(event.get("event_type"),"");require(number(event.get("schema_version"))==1,422,"UNSUPPORTED_EVENT_VERSION");require(event.get("payload") instanceof Map<?,?>,422,"INVALID_EVENT");@SuppressWarnings("unchecked")var p=(Map<String,Object>)event.get("payload");UUID eventId=id(event.get("event_id"));require(SUPPORTED_EVENTS.contains(type),422,"UNSUPPORTED_EVENT");
        if(type.startsWith("identity."))s.lockUser(id(p.get("user_id")));
        if(s.update(INSERT_INBOX_EVENTS_3,eventId)==0)return;
        if(type.equals("catalog.destination.changed.v1")){destination(p);}
        else if(type.equals("catalog.festival.changed.v1")){festivalChanged(p);}
        else if(type.startsWith("catalog.place.")){UUID place=id(p.get("place_id"));long version=number(p.get("version"));String status=Objects.toString(p.get("status"),"");require(Set.of("DRAFT","PUBLISHED","HIDDEN","ARCHIVED").contains(status)&&version>0,422,"INVALID_VISIBILITY");
            var trips=s.queryForList(SELECT_TRIPS_4,place,version);
            s.update(UPDATE_PLACE_SNAPSHOTS_5,status,version,place,version);
            for(var trip:trips)s.changed((UUID)trip.get("trip_id"),(UUID)trip.get("user_id"),"PLACE_VISIBILITY_CHANGED");
        }else if(type.equals("identity.user.status-changed.v1")){UUID user=id(p.get("user_id"));String status=p.get("status").toString();long version=number(p.get("version"));require(Set.of("ACTIVE","DISABLED","DELETED","LOCKED").contains(status),422,"INVALID_USER_STATUS");s.update(INSERT_USER_STATUS_6,user,status,version);
        }else{UUID user=id(p.get("user_id")),request=id(p.get("deletion_request_id"));s.queryForList(SELECT_TRIPS_7,user);s.update(INSERT_USER_TOMBSTONES_8,user,request);s.update(DELETE_OUTBOX_EVENTS_9,user.toString());s.update(DELETE_TRIPS_10,user);s.update(DELETE_IDEMPOTENCY_RECORDS_11,user.toString());s.queryForList(PURGE_USER_AUDIT,user);s.update(DELETE_USER_STATUS_13,user);s.event(request,number(event.get("aggregate_version")),"domain.user-data-deleted.v1",map("deletion_request_id",request,"service","trip","status","COMPLETED","artifact_handling","Trips, snapshots, items, transfers, private audit and idempotency data purged; tombstone retained"));}
    }
}
