package vn.smarttravel.catalog.places.repository;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence;

/** Persistent source-to-place mapping preserving external IDs such as osm:node:123 (Plan 02 Phase 5). */
@Repository
public class PlaceSourceRefRepository {
    private final JdbcTemplate db;

    public PlaceSourceRefRepository(JdbcTemplate db) {
        this.db = db;
    }

    public List<Map<String, Object>> list(Map<String, String> filters) {
        var sql = new StringBuilder(
                "SELECT source_ref_id, source, external_id, place_id, batch_id, created_at, updated_at FROM catalog.place_source_refs WHERE 1=1");
        var args = new ArrayList<Object>();
        if (hasText(filters.get("source"))) {
            sql.append(" AND source = ?");
            args.add(filters.get("source").trim());
        }
        if (hasText(filters.get("externalId"))) {
            sql.append(" AND external_id = ?");
            args.add(filters.get("externalId").trim());
        }
        if (hasText(filters.get("placeId"))) {
            sql.append(" AND place_id = ?");
            args.add(parseUuid(filters.get("placeId"), "placeId"));
        }
        if (hasText(filters.get("batchId"))) {
            sql.append(" AND batch_id = ?");
            args.add(filters.get("batchId").trim());
        }
        sql.append(" ORDER BY created_at ASC, source_ref_id ASC");
        return db.queryForList(sql.toString(), args.toArray());
    }

    @Transactional
    public Map<String, Object> upsert(Map<String, Object> input, UUID actor) {
        UserMutationFence.acquire(db, actor);
        String source = requireText(input.get("source"), 64, "source");
        String externalId = requireText(input.get("external_id"), 255, "external_id");
        UUID placeId = parseUuid(String.valueOf(input.getOrDefault("place_id", "")), "place_id");
        String batchId = optionalText(input.get("batch_id"), 64, "batch_id");

        Integer placeExists = db.queryForObject(
                "SELECT count(*) FROM catalog.places WHERE place_id = ?", Integer.class, placeId);
        if (placeExists == null || placeExists != 1) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Place not found");
        }

        var existing = db.queryForList(
                "SELECT source_ref_id, source, external_id, place_id, batch_id, created_at, updated_at FROM catalog.place_source_refs WHERE source = ? AND external_id = ? FOR UPDATE",
                source, externalId);
        if (!existing.isEmpty()) {
            var row = existing.getFirst();
            UUID existingPlaceId = (UUID) row.get("place_id");
            if (!existingPlaceId.equals(placeId)) {
                throw new ResponseStatusException(
                        HttpStatus.CONFLICT,
                        "Source reference already bound to a different place_id");
            }
            UUID refId = (UUID) row.get("source_ref_id");
            db.update(
                    "UPDATE catalog.place_source_refs SET batch_id = COALESCE(?, batch_id), updated_at = now() WHERE source_ref_id = ?",
                    batchId, refId);
            return db.queryForMap(
                    "SELECT source_ref_id, source, external_id, place_id, batch_id, created_at, updated_at FROM catalog.place_source_refs WHERE source_ref_id = ?",
                    refId);
        }

        UUID refId = UUID.randomUUID();
        db.update(
                "INSERT INTO catalog.place_source_refs(source_ref_id, source, external_id, place_id, batch_id) VALUES (?, ?, ?, ?, ?)",
                refId, source, externalId, placeId, batchId);
        return db.queryForMap(
                "SELECT source_ref_id, source, external_id, place_id, batch_id, created_at, updated_at FROM catalog.place_source_refs WHERE source_ref_id = ?",
                refId);
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    private static String requireText(Object raw, int maxLen, String field) {
        if (raw == null || raw.toString().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, field + " is required");
        }
        String trimmed = raw.toString().trim();
        if (trimmed.length() > maxLen) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, field + " exceeds " + maxLen + " characters");
        }
        return trimmed;
    }

    private static String optionalText(Object raw, int maxLen, String field) {
        if (raw == null || raw.toString().isBlank()) return null;
        String trimmed = raw.toString().trim();
        if (trimmed.length() > maxLen) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, field + " exceeds " + maxLen + " characters");
        }
        return trimmed;
    }

    private static UUID parseUuid(String raw, String field) {
        try {
            return UUID.fromString(raw.trim());
        } catch (IllegalArgumentException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid " + field);
        }
    }
}
