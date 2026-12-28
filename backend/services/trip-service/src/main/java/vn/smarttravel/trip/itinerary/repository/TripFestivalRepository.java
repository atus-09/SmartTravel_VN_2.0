package vn.smarttravel.trip.itinerary.repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** Persistence repository for trip.trip_festival_matches (Plan 02 Phase 7A, P7-1, P7-2, X3). */
@Repository
public class TripFestivalRepository {
    private final JdbcTemplate db;
    private final TripStore store;

    public TripFestivalRepository(JdbcTemplate db, TripStore store) {
        this.db = db;
        this.store = store;
    }

    public List<Map<String, Object>> listByTrip(UUID tripId) {
        return db.queryForList("""
                SELECT m.*, d.destination_name_snapshot AS destination_name
                FROM trip.trip_festival_matches m
                JOIN trip.trip_destinations d
                  ON d.trip_id = m.trip_id AND d.trip_destination_id = m.trip_destination_id
                WHERE m.trip_id = ?
                ORDER BY m.matched_from ASC, m.festival_id ASC, m.schedule_id ASC
                """, tripId);
    }

    public List<Map<String, Object>> listBySegment(UUID tripDestinationId) {
        return db.queryForList("""
                SELECT * FROM trip.trip_festival_matches
                WHERE trip_destination_id = ?
                ORDER BY matched_from ASC, festival_id ASC, schedule_id ASC
                """, tripDestinationId);
    }

    public List<Map<String, Object>> listByFestival(UUID festivalId) {
        return db.queryForList("""
                SELECT * FROM trip.trip_festival_matches
                WHERE festival_id = ?
                ORDER BY trip_id, trip_destination_id, schedule_id
                """, festivalId);
    }

    public Optional<Map<String, Object>> findByTripAndMatchId(UUID tripId, UUID matchId) {
        var rows = db.queryForList("""
                SELECT m.*, d.destination_name_snapshot AS destination_name
                FROM trip.trip_festival_matches m
                JOIN trip.trip_destinations d
                  ON d.trip_id = m.trip_id AND d.trip_destination_id = m.trip_destination_id
                WHERE m.trip_id = ? AND m.match_id = ?
                """, tripId, matchId);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    public void upsertMatch(
            UUID tripId,
            UUID tripDestinationId,
            UUID festivalId,
            UUID scheduleId,
            long festivalVersion,
            Instant matchedFrom,
            Instant matchedUntil,
            String matchConfidence,
            String matchStatus,
            Map<String, Object> snapshotMap) {
        db.update("""
                INSERT INTO trip.trip_festival_matches(
                  match_id, trip_id, trip_destination_id, festival_id, schedule_id,
                  festival_version, matched_from, matched_until,
                  match_confidence, match_status, festival_snapshot, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, now())
                ON CONFLICT (trip_destination_id, festival_id, schedule_id) DO UPDATE SET
                  festival_version = EXCLUDED.festival_version,
                  matched_from = EXCLUDED.matched_from,
                  matched_until = EXCLUDED.matched_until,
                  match_confidence = EXCLUDED.match_confidence,
                  match_status = EXCLUDED.match_status,
                  festival_snapshot = EXCLUDED.festival_snapshot,
                  updated_at = now()
                """,
                UUID.randomUUID(), tripId, tripDestinationId, festivalId, scheduleId,
                festivalVersion, Timestamp.from(matchedFrom), Timestamp.from(matchedUntil),
                matchConfidence, matchStatus, store.encode(snapshotMap));
    }

    public int updateStatus(UUID matchId, String matchStatus, Map<String, Object> snapshotMap) {
        if (snapshotMap != null) {
            return db.update("""
                    UPDATE trip.trip_festival_matches
                    SET match_status = ?, festival_snapshot = ?::jsonb, updated_at = now()
                    WHERE match_id = ?
                    """, matchStatus, store.encode(snapshotMap), matchId);
        }
        return db.update("""
                UPDATE trip.trip_festival_matches
                SET match_status = ?, updated_at = now()
                WHERE match_id = ?
                """, matchStatus, matchId);
    }

    public int updateStatusAndVersion(UUID matchId, String matchStatus, long version, Map<String, Object> snapshotMap) {
        return db.update("""
                UPDATE trip.trip_festival_matches
                SET match_status = ?, festival_version = ?, festival_snapshot = ?::jsonb, updated_at = now()
                WHERE match_id = ?
                """, matchStatus, version, store.encode(snapshotMap), matchId);
    }

    public int updateLastNotifiedVersion(UUID matchId, long version) {
        return db.update("""
                UPDATE trip.trip_festival_matches
                SET last_notified_version = GREATEST(last_notified_version, ?), updated_at = now()
                WHERE match_id = ?
                """, version, matchId);
    }

    public int updateLastNotifiedVersionForTripFestival(UUID tripId, UUID festivalId, long version) {
        return db.update("""
                UPDATE trip.trip_festival_matches
                SET last_notified_version = GREATEST(last_notified_version, ?), updated_at = now()
                WHERE trip_id = ? AND festival_id = ?
                """, version, tripId, festivalId);
    }

    public List<Map<String, Object>> findActiveSegmentsForDestinations(Collection<UUID> destinationIds, java.time.LocalDate todayVn) {
        if (destinationIds == null || destinationIds.isEmpty()) return List.of();
        var placeholders = String.join(",", Collections.nCopies(destinationIds.size(), "?"));
        var args = new ArrayList<Object>(destinationIds.size() + 1);
        args.addAll(destinationIds);
        args.add(todayVn);
        return db.queryForList("""
                SELECT d.trip_destination_id, d.trip_id, d.destination_id, d.destination_name_snapshot AS destination_name,
                       d.start_date, d.end_date, t.user_id, t.version AS trip_version, t.status AS trip_status
                FROM trip.trip_destinations d
                JOIN trip.trips t ON t.trip_id = d.trip_id
                WHERE t.deleted_at IS NULL
                  AND t.status NOT IN ('COMPLETED', 'CANCELLED')
                  AND d.destination_id IN (""" + placeholders + """
                )
                  AND d.end_date >= ?
                ORDER BY d.trip_id ASC, d.trip_destination_id ASC
                """, args.toArray());
    }

    public List<Map<String, Object>> findActiveMatchesForFestival(UUID festivalId, java.time.LocalDate todayVn) {
        return db.queryForList("""
                SELECT m.*, d.destination_id, d.destination_name_snapshot AS destination_name,
                       d.start_date, d.end_date, t.user_id, t.version AS trip_version
                FROM trip.trip_festival_matches m
                JOIN trip.trip_destinations d
                  ON d.trip_id = m.trip_id AND d.trip_destination_id = m.trip_destination_id
                JOIN trip.trips t ON t.trip_id = m.trip_id
                WHERE m.festival_id = ?
                  AND t.deleted_at IS NULL
                  AND t.status NOT IN ('COMPLETED', 'CANCELLED')
                  AND d.end_date >= ?
                ORDER BY m.trip_id ASC, m.trip_destination_id ASC, m.schedule_id ASC
                """, festivalId, todayVn);
    }

    public int setDismissed(UUID tripId, UUID matchId) {
        return db.update("""
                UPDATE trip.trip_festival_matches
                SET dismissed_at = COALESCE(dismissed_at, now()), updated_at = now()
                WHERE trip_id = ? AND match_id = ?
                """, tripId, matchId);
    }

    public int setAddedItem(UUID tripId, UUID matchId, UUID itemId) {
        return db.update("""
                UPDATE trip.trip_festival_matches
                SET added_item_id = ?, updated_at = now()
                WHERE trip_id = ? AND match_id = ?
                """, itemId, tripId, matchId);
    }

    public int markSegmentMatchesStaleExcluding(UUID tripDestinationId, Set<String> keepKeys) {
        var rows = listBySegment(tripDestinationId);
        int changed = 0;
        for (var row : rows) {
            String key = row.get("festival_id") + ":" + row.get("schedule_id");
            if (!keepKeys.contains(key) && !"STALE".equals(row.get("match_status"))) {
                changed += updateStatus((UUID) row.get("match_id"), "STALE", null);
            }
        }
        return changed;
    }

    public int markAllSegmentMatchesStale(UUID tripDestinationId) {
        return db.update("""
                UPDATE trip.trip_festival_matches
                SET match_status = 'STALE', updated_at = now()
                WHERE trip_destination_id = ? AND match_status <> 'STALE'
                """, tripDestinationId);
    }
}
