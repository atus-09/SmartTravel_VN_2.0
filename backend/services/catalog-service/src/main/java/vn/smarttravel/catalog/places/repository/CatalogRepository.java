package vn.smarttravel.catalog.places.repository;

import java.text.Normalizer;
import java.util.*;
import java.time.Instant;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

/** Canonical mutations always lock the parent, retain a snapshot, audit and emit atomically. */
@Repository
public class CatalogRepository {
    private final JdbcTemplate db;
    private final ObjectMapper json;
    public CatalogRepository(JdbcTemplate db, ObjectMapper json) { this.db=db; this.json=json; }
    public static String normalize(String text) {
        return Normalizer.normalize(text, Normalizer.Form.NFD).replaceAll("\\p{M}", "")
                .replace('đ','d').replace('Đ','D').toLowerCase(Locale.ROOT);
    }
    private static final java.time.format.DateTimeFormatter HH_MM = java.time.format.DateTimeFormatter.ofPattern("HH:mm");
    private String encode(Object value) { try { return json.writeValueAsString(value); } catch(Exception e) { throw new IllegalArgumentException("Invalid JSON", e); } }
    private UUID uuid(Object value) { return UUID.fromString(value.toString()); }
    private static String formatTime(Object value) {
        if (value instanceof java.sql.Time time) return time.toLocalTime().format(HH_MM);
        return java.time.LocalTime.parse(value.toString()).format(HH_MM);
    }
    public static List<Map<String,Object>> queryUuidArray(JdbcTemplate db, String sql, UUID[] ids) {
        return db.query(con -> {
            var ps = con.prepareStatement(sql);
            ps.setArray(1, con.createArrayOf("uuid", ids));
            return ps;
        }, new org.springframework.jdbc.core.ColumnMapRowMapper());
    }
    private static void normalizePlaceRow(Map<String,Object> row) {
        row.remove("location"); row.remove("search_document"); row.remove("created_by"); row.remove("field_precedence"); row.remove("own_pricing");
        row.put("name", row.get("name_vi")); row.put("latitude", row.get("lat")); row.put("longitude", row.get("lon"));
        row.put("source_version", row.get("version")); row.put("price", row.get("price_min"));
    }
    private List<Map<String,Object>> hydratePlaces(List<Map<String,Object>> rows) {
        if (rows.isEmpty()) return rows;
        var byId = new LinkedHashMap<UUID, Map<String,Object>>();
        var byGeo = new HashMap<UUID, List<Map<String,Object>>>();
        for (var row : rows) {
            normalizePlaceRow(row);
            row.put("category_ids", new ArrayList<UUID>());
            row.put("tag_ids", new ArrayList<UUID>());
            row.put("amenity_ids", new ArrayList<UUID>());
            row.put("opening_hours", new ArrayList<Map<String,Object>>());
            row.put("media", new ArrayList<Map<String,Object>>());
            row.put("media_keys", new ArrayList<String>());
            row.put("destination_ids", new ArrayList<UUID>());
            UUID placeId = (UUID) row.get("place_id");
            byId.put(placeId, row);
            if (row.get("geographic_unit_id") instanceof UUID geoId) {
                byGeo.computeIfAbsent(geoId, k -> new ArrayList<>()).add(row);
            }
        }
        UUID[] placeIds = byId.keySet().toArray(UUID[]::new);
        for (var r : queryUuidArray(db, """
                WITH target_places AS (SELECT unnest(?) AS place_id)
                SELECT 1 AS k, c.place_id, c.category_id AS uid
                FROM catalog.place_categories c JOIN target_places t USING(place_id)
                UNION ALL
                SELECT 2 AS k, g.place_id, g.tag_id AS uid
                FROM catalog.place_tags g JOIN target_places t USING(place_id)
                UNION ALL
                SELECT 3 AS k, a.place_id, a.amenity_id AS uid
                FROM catalog.place_amenities a JOIN target_places t USING(place_id)
                ORDER BY k, place_id, uid
                """, placeIds)) {
            int kind = ((Number) r.get("k")).intValue();
            Map<String,Object> target = byId.get((UUID) r.get("place_id"));
            String field = switch (kind) {
                case 1 -> "category_ids";
                case 2 -> "tag_ids";
                default -> "amenity_ids";
            };
            @SuppressWarnings("unchecked") var list = (List<UUID>) target.get(field);
            list.add((UUID) r.get("uid"));
        }
        for (var r : queryUuidArray(db, """
                SELECT pm.place_id, m.media_id, m.object_key, m.author, m.license, m.source_page_url, pm.alt_text, pm.sort_order
                FROM catalog.place_media pm
                JOIN catalog.media_assets m USING(media_id)
                WHERE pm.place_id = ANY(?)
                  AND m.moderation_status='APPROVED'
                  AND m.object_key NOT LIKE 'private/%'
                ORDER BY pm.place_id, pm.sort_order, m.media_id
                """, placeIds)) {
            UUID placeId = (UUID) r.remove("place_id");
            Map<String,Object> target = byId.get(placeId);
            @SuppressWarnings("unchecked") var mediaList = (List<Map<String,Object>>) target.get("media");
            mediaList.add(r);
            String key = Objects.toString(r.get("object_key"), "");
            if (!key.startsWith("private/")) {
                @SuppressWarnings("unchecked") var keyList = (List<String>) target.get("media_keys");
                keyList.add(key);
            }
        }
        for (var r : queryUuidArray(db, "SELECT place_id, day_of_week weekday, to_char(open_time,'HH24:MI') open, to_char(close_time,'HH24:MI') close, end_day_offset=1 overnight FROM catalog.opening_hours WHERE place_id = ANY(?) ORDER BY place_id, day_of_week, open_time", placeIds)) {
            UUID placeId = (UUID) r.remove("place_id");
            @SuppressWarnings("unchecked") var list = (List<Map<String,Object>>) byId.get(placeId).get("opening_hours");
            list.add(r);
        }
        if (!byGeo.isEmpty()) {
            UUID[] geoIds = byGeo.keySet().toArray(UUID[]::new);
            for (var r : queryUuidArray(db, """
                    WITH RECURSIVE ancestors AS (
                      SELECT geographic_unit_id AS leaf_id, geographic_unit_id, parent_id
                      FROM catalog.geographic_units WHERE geographic_unit_id = ANY(?)
                      UNION
                      SELECT a.leaf_id, u.geographic_unit_id, u.parent_id
                      FROM catalog.geographic_units u JOIN ancestors a ON a.parent_id = u.geographic_unit_id
                    )
                    SELECT DISTINCT a.leaf_id, dg.destination_id
                    FROM ancestors a JOIN catalog.destination_geo dg ON dg.geographic_unit_id = a.geographic_unit_id
                    ORDER BY a.leaf_id, dg.destination_id
                    """, geoIds)) {
                UUID destId = (UUID) r.get("destination_id");
                for (var row : byGeo.get((UUID) r.get("leaf_id"))) {
                    @SuppressWarnings("unchecked") var list = (List<UUID>) row.get("destination_ids");
                    list.add(destId);
                }
            }
        }
        return rows;
    }
    public Map<String,Object> validateBatch(List<UUID> ids) {
        var rows = queryUuidArray(db, "SELECT place_id, status, version FROM catalog.places WHERE place_id = ANY(?)", ids.toArray(UUID[]::new));
        var byId = new HashMap<UUID, Map<String,Object>>(rows.size());
        for (var row : rows) byId.put((UUID) row.get("place_id"), row);
        var items = new ArrayList<Map<String,Object>>(rows.size());
        var missing = new ArrayList<UUID>();
        for (UUID id : ids) {
            var row = byId.get(id);
            if (row == null) missing.add(id);
            else items.add(Map.of("place_id", id, "public", "PUBLISHED".equals(row.get("status")), "version", row.get("version")));
        }
        return Map.of("items", items, "missing_ids", missing);
    }
    public Map<String,Object> place(UUID id, boolean publicOnly) {
        var rows=db.queryForList("SELECT p.*, ST_Y(location::geometry) lat, ST_X(location::geometry) lon, r.review_count,r.rating_avg FROM catalog.places p LEFT JOIN catalog.place_rating_summary r USING(place_id) WHERE p.place_id=?"+(publicOnly?" AND p.status='PUBLISHED'":""),id);
        if(rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Place unavailable");
        var result=rows.getFirst();
        normalizePlaceRow(result);
        var categoryIds=db.queryForList("SELECT category_id FROM catalog.place_categories WHERE place_id=? ORDER BY category_id",UUID.class,id);
        var amenityIds=db.queryForList("SELECT amenity_id FROM catalog.place_amenities WHERE place_id=? ORDER BY amenity_id",UUID.class,id);
        var hours=db.queryForList("SELECT * FROM catalog.opening_hours WHERE place_id=? ORDER BY day_of_week,open_time",id);
        var media=db.queryForList("SELECT m.media_id,m.object_key,m.author,m.license,m.source_page_url,pm.alt_text,pm.sort_order FROM catalog.place_media pm JOIN catalog.media_assets m USING(media_id) WHERE pm.place_id=? AND m.moderation_status='APPROVED' AND m.object_key NOT LIKE 'private/%' ORDER BY pm.sort_order,m.media_id",id);
        result.put("category_ids",categoryIds);
        result.put("categories",categoryIds.stream().map(cid->Map.<String,Object>of("category_id",cid)).toList());
        result.put("tag_ids",db.queryForList("SELECT tag_id FROM catalog.place_tags WHERE place_id=? ORDER BY tag_id",UUID.class,id));
        result.put("amenity_ids",amenityIds);
        result.put("amenities",amenityIds.stream().map(aid->Map.<String,Object>of("amenity_id",aid)).toList());
        result.put("hours",hours);
        result.put("hours_known",!hours.isEmpty());
        result.put("opening_hours",hours.stream().map(h->{var item=new LinkedHashMap<String,Object>();item.put("weekday",h.get("day_of_week"));item.put("open",formatTime(h.get("open_time")));item.put("close",formatTime(h.get("close_time")));item.put("overnight",h.get("end_day_offset") instanceof Number n&&n.intValue()==1);return (Map<String,Object>)item;}).toList());
        result.put("opening_exceptions",db.queryForList("SELECT * FROM catalog.opening_exceptions WHERE place_id=? ORDER BY local_date,open_time",id));
        result.put("media",media);
        result.put("media_keys",media.stream().map(m->Objects.toString(m.get("object_key"),"")).filter(k->!k.startsWith("private/")).toList());
        result.put("destination_ids",result.get("geographic_unit_id")==null?List.of():db.queryForList("WITH RECURSIVE ancestors AS (SELECT geographic_unit_id,parent_id FROM catalog.geographic_units WHERE geographic_unit_id=? UNION SELECT u.geographic_unit_id,u.parent_id FROM catalog.geographic_units u JOIN ancestors a ON a.parent_id=u.geographic_unit_id) SELECT DISTINCT destination_id FROM catalog.destination_geo WHERE geographic_unit_id IN (SELECT geographic_unit_id FROM ancestors) ORDER BY destination_id",UUID.class,result.get("geographic_unit_id")));
        return result;
    }
    public List<Map<String,Object>> search(Map<String,String> filters) {
        int limit=Integer.parseInt(filters.getOrDefault("limit","20"));
        if(limit<1||limit>100) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid limit");
        var sql=new StringBuilder("SELECT p.*,r.rating_avg,r.review_count,ST_Y(location::geometry) lat,ST_X(location::geometry) lon FROM catalog.places p LEFT JOIN catalog.place_rating_summary r USING(place_id) WHERE p.status='PUBLISHED'");
        var args=new ArrayList<Object>();
        if(filters.containsKey("q")&&(filters.get("q").isBlank()||filters.get("q").length()>1024))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid search text");if(filters.containsKey("type")){String type=filters.get("type");if(type.isBlank()||type.length()>1024)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid place type");sql.append(" AND (EXISTS(SELECT 1 FROM catalog.place_categories pc JOIN catalog.categories c USING(category_id) WHERE pc.place_id=p.place_id AND c.code=?) OR EXISTS(SELECT 1 FROM catalog.offerings o WHERE o.place_id=p.place_id AND o.item_type=? AND o.status='PUBLISHED'))");args.add(type);args.add(type.toUpperCase(Locale.ROOT));}if(filters.containsKey("q")) {sql.append(" AND (p.search_document @@ plainto_tsquery('simple',?) OR EXISTS(SELECT 1 FROM catalog.place_aliases a WHERE a.place_id=p.place_id AND a.normalized_alias LIKE ?))"); args.add(normalize(filters.get("q")));args.add("%"+normalize(filters.get("q"))+"%");}
        if(filters.containsKey("categoryId")){sql.append(" AND EXISTS(SELECT 1 FROM catalog.place_categories c WHERE c.place_id=p.place_id AND c.category_id=?)");args.add(uuid(filters.get("categoryId")));}
        if(filters.containsKey("geographicUnitId")){sql.append(" AND p.geographic_unit_id IN (WITH RECURSIVE g AS (SELECT geographic_unit_id FROM catalog.geographic_units WHERE geographic_unit_id=? UNION ALL SELECT u.geographic_unit_id FROM catalog.geographic_units u JOIN g ON u.parent_id=g.geographic_unit_id) SELECT geographic_unit_id FROM g)");args.add(uuid(filters.get("geographicUnitId")));}
        if(filters.containsKey("destinationId")){sql.append(" AND p.geographic_unit_id IN (WITH RECURSIVE g AS (SELECT geographic_unit_id FROM catalog.destination_geo WHERE destination_id=? UNION ALL SELECT u.geographic_unit_id FROM catalog.geographic_units u JOIN g ON u.parent_id=g.geographic_unit_id) SELECT geographic_unit_id FROM g)");args.add(uuid(filters.get("destinationId")));}
        for(String key:List.of("minRating")) if(filters.containsKey(key)){sql.append(" AND r.rating_avg>=?");var amount=new java.math.BigDecimal(filters.get(key));if(amount.signum()<0||amount.compareTo(java.math.BigDecimal.valueOf(5))>0)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid search bound");args.add(amount);}
        boolean overlapMode = "OVERLAP".equalsIgnoreCase(filters.get("priceMatch"))
                || "true".equalsIgnoreCase(filters.get("freeOnly"))
                || filters.containsKey("priceUnit");
        if (overlapMode) {
            String currency = filters.getOrDefault("currency", "VND");
            if (!"VND".equals(currency)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unsupported currency");
            String unit = filters.get("priceUnit");
            if (unit != null && !unit.isBlank() && !VALID_PRICE_UNITS.contains(unit)) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid priceUnit");
            }
            java.math.BigDecimal minPrice = filters.containsKey("minPrice") ? parsePriceAmount(filters.get("minPrice")) : null;
            java.math.BigDecimal maxPrice = filters.containsKey("maxPrice") ? parsePriceAmount(filters.get("maxPrice")) : null;
            if (minPrice != null && maxPrice != null && minPrice.compareTo(maxPrice) > 0) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid price range");
            }
            boolean freeOnly = "true".equalsIgnoreCase(filters.get("freeOnly"));
            boolean includeUnknown = "true".equalsIgnoreCase(filters.get("includeUnknownPrice"));
            if (freeOnly || minPrice != null || maxPrice != null || (unit != null && !unit.isBlank())) {
                String matchExpr;
                var matchArgs = new ArrayList<Object>();
                String eligibleRows = "(SELECT p.price_unit, p.price_status, p.price_min, p.price_max FROM (SELECT 1) _ WHERE p.price_status IN ('VERIFIED','FREE') AND p.currency = ? AND NOT EXISTS (SELECT 1 FROM catalog.offerings po WHERE po.place_id = p.place_id AND po.is_primary = true AND po.status = 'PUBLISHED' AND po.item_type <> 'EVENT') UNION ALL SELECT o.price_unit, o.price_status, o.price_min, o.price_max FROM catalog.offerings o WHERE o.place_id = p.place_id AND o.status = 'PUBLISHED' AND o.item_type <> 'EVENT' AND o.price_status IN ('VERIFIED','FREE') AND o.currency = ?) pr";
                if (freeOnly) {
                    matchExpr = "EXISTS (SELECT 1 FROM " + eligibleRows + " WHERE pr.price_status = 'FREE')";
                    matchArgs.add(currency);
                    matchArgs.add(currency);
                } else {
                    var cond = new StringBuilder("EXISTS (SELECT 1 FROM " + eligibleRows + " WHERE 1=1");
                    matchArgs.add(currency);
                    matchArgs.add(currency);
                    if (unit != null && !unit.isBlank()) {
                        cond.append(" AND pr.price_unit = ?");
                        matchArgs.add(unit);
                    }
                    cond.append(" AND ((pr.price_status = 'VERIFIED' AND (pr.price_min IS NOT NULL OR pr.price_max IS NOT NULL)");
                    if (maxPrice != null) {
                        cond.append(" AND (pr.price_min IS NULL OR pr.price_min <= ?)");
                        matchArgs.add(maxPrice);
                    }
                    if (minPrice != null) {
                        cond.append(" AND (pr.price_max IS NULL OR pr.price_max >= ?)");
                        matchArgs.add(minPrice);
                    }
                    cond.append(") OR (pr.price_status = 'FREE'");
                    if (maxPrice != null) {
                        cond.append(" AND 0 <= ?");
                        matchArgs.add(maxPrice);
                    }
                    if (minPrice != null) {
                        cond.append(" AND 0 >= ?");
                        matchArgs.add(minPrice);
                    }
                    cond.append(")))");
                    matchExpr = cond.toString();
                }
                if (includeUnknown) {
                    sql.append(" AND (").append(matchExpr).append(" OR NOT EXISTS (SELECT 1 FROM ").append(eligibleRows).append("))");
                    args.addAll(matchArgs);
                    args.add(currency);
                    args.add(currency);
                } else {
                    sql.append(" AND ").append(matchExpr);
                    args.addAll(matchArgs);
                }
            }
        } else {
            for(String key:List.of("minPrice","maxPrice")) if(filters.containsKey(key)){sql.append(key.equals("minPrice")?" AND p.price_min>=?":" AND p.price_max<=?");var amount=new java.math.BigDecimal(filters.get(key));if(amount.signum()<0)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid search bound");args.add(amount);}
            if(filters.containsKey("minPrice")||filters.containsKey("maxPrice")){sql.append(" AND p.currency=?");args.add(filters.getOrDefault("currency","VND"));}
        }
        if(filters.containsKey("radiusM")) {double radius=Double.parseDouble(filters.get("radiusM"));double lat=Double.parseDouble(filters.get("lat"));double lon=Double.parseDouble(filters.get("lon"));if(!Double.isFinite(radius)||!Double.isFinite(lat)||!Double.isFinite(lon)||radius<=0||radius>100000||Math.abs(lat)>90||Math.abs(lon)>180) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid geo bounds");sql.append(" AND ST_DWithin(p.location,ST_SetSRID(ST_MakePoint(?,?),4326)::geography,?)");args.add(lon);args.add(lat);args.add(radius);}
        if(filters.containsKey("afterId")){sql.append(" AND p.place_id>?");args.add(uuid(filters.get("afterId")));}
        sql.append(" ORDER BY p.place_id LIMIT ?");args.add(limit+1);
        return hydratePlaces(db.queryForList(sql.toString(),args.toArray()));
    }
    @Transactional
    public Map<String,Object> create(Map<String,Object> input,UUID actor) {vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence.acquire(db,actor);
        input=aliases(input);
        UUID id=input.containsKey("place_id")?uuid(input.get("place_id")):UUID.randomUUID();
        input.putIfAbsent("address",Objects.toString(input.get("name_vi"),""));validate(input);
        java.math.BigDecimal priceMin = parsePriceAmount(input.get("price_min"));
        java.math.BigDecimal priceMax = parsePriceAmount(input.get("price_max"));
        String priceUnit = normalizeNullableText(input.get("price_unit"));
        String priceStatus = Objects.toString(input.getOrDefault("price_status", "UNKNOWN"), "UNKNOWN");
        String currency = Objects.toString(input.getOrDefault("currency", "VND"), "VND");
        String sourceUrl = normalizeNullableText(input.get("price_source_url"));
        String sourceNote = normalizeNullableText(input.get("price_source_note"));
        java.sql.Timestamp verifiedAt = parseVerifiedAt(input.get("price_verified_at"));
        validatePricingState(priceMin, priceMax, priceUnit, priceStatus, currency, sourceUrl, sourceNote, verifiedAt);
        db.update("INSERT INTO catalog.places(place_id,geographic_unit_id,name_vi,name_en,address,description,location,price_min,price_max,price_unit,price_status,price_source_url,price_source_note,price_verified_at,pricing_version,currency,created_by,search_document) VALUES(?,?,?,?,?,?,ST_SetSRID(ST_MakePoint(?,?),4326)::geography,?,?,?,?,?,?,?,1,?,?,catalog.place_search_document(?,?))",
                id,uuid(input.get("geographic_unit_id")),input.get("name_vi"),input.get("name_en"),input.get("address"),input.get("description"),input.get("lon"),input.get("lat"),
                priceMin,priceMax,priceUnit,priceStatus,sourceUrl,sourceNote,verifiedAt,currency,actor,input.get("name_vi"),input.get("address"));
        if(actor!=null){var precedence=new LinkedHashMap<String,Integer>();for(String field:input.keySet())precedence.put(field,4);db.update("UPDATE catalog.places SET field_precedence=?::jsonb WHERE place_id=?",encode(precedence),id);}related(id,input);snapshot(id,actor,"CREATE");emitPlacePricingChanged(id); return place(id,false);
    }
    public static final Set<String> VALID_PRICE_UNITS = Set.of("PER_ITEM", "PER_PERSON", "PER_TICKET", "PER_VISIT", "PER_NIGHT");
    public static final Set<String> VALID_PRICE_STATUSES = Set.of("UNKNOWN", "FREE", "VERIFIED");
    private static final Set<String> PRICING_FIELDS = Set.of("price_min", "price_max", "price_unit", "price_status", "price_source_url", "price_source_note", "price_verified_at", "currency");
    public static String normalizeNullableText(Object value) {
        if (value == null) return null;
        String trimmed = value.toString().trim();
        return trimmed.isEmpty() ? null : trimmed;
    }
    public static java.math.BigDecimal parsePriceAmount(Object value) {
        if (value == null) return null;
        String raw = value.toString().trim();
        if (raw.isEmpty()) return null;
        try {
            var amount = new java.math.BigDecimal(raw);
            if (amount.signum() < 0) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Negative price is not allowed");
            return amount;
        } catch (NumberFormatException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid price amount");
        }
    }
    public static java.sql.Timestamp parseVerifiedAt(Object value) {
        if (value == null) return null;
        if (value instanceof java.sql.Timestamp ts) return ts;
        if (value instanceof java.time.OffsetDateTime odt) return java.sql.Timestamp.from(odt.toInstant());
        if (value instanceof Instant instant) return java.sql.Timestamp.from(instant);
        String raw = value.toString().trim();
        if (raw.isEmpty()) return null;
        try {
            return java.sql.Timestamp.from(java.time.OffsetDateTime.parse(raw).toInstant());
        } catch (Exception ex) {
            try { return java.sql.Timestamp.from(Instant.parse(raw)); }
            catch (Exception ex2) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid price_verified_at timestamp"); }
        }
    }
    public static void validatePricingState(
            java.math.BigDecimal priceMin, java.math.BigDecimal priceMax,
            String priceUnit, String priceStatus, String currency,
            String sourceUrl, String sourceNote, java.sql.Timestamp verifiedAt) {
        if (currency == null || !"VND".equals(currency)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unsupported currency");
        }
        if (priceUnit != null && !VALID_PRICE_UNITS.contains(priceUnit)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid price_unit");
        }
        if (priceStatus == null || !VALID_PRICE_STATUSES.contains(priceStatus)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid price_status");
        }
        if (priceMin != null && priceMin.signum() < 0) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Negative price_min");
        if (priceMax != null && priceMax.signum() < 0) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Negative price_max");
        if (priceMin != null && priceMax != null && priceMin.compareTo(priceMax) > 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "price_min must be <= price_max");
        }
        if ("FREE".equals(priceStatus)) {
            if ((priceMin != null && priceMin.signum() > 0) || (priceMax != null && priceMax.signum() > 0)) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "FREE price must be 0 or null");
            }
            if ((sourceUrl == null && sourceNote == null) || verifiedAt == null) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "FREE price requires source and price_verified_at");
            }
        } else if ("VERIFIED".equals(priceStatus)) {
            if (priceMin == null && priceMax == null) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "VERIFIED price requires price_min or price_max");
            }
            if ((sourceUrl == null && sourceNote == null) || verifiedAt == null) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "VERIFIED price requires source and price_verified_at");
            }
        }
    }
    private void validatePriceUnit(Map<String,Object> input) {
        if (input.containsKey("price_unit") && input.get("price_unit") != null && !VALID_PRICE_UNITS.contains(input.get("price_unit").toString())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid price_unit");
        }
    }
    private void validate(Map<String,Object> input) {
        for(String field:List.of("name_vi","address","geographic_unit_id","lat","lon")) if(input.get(field)==null||input.get(field).toString().isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Missing "+field);
        if(!Double.isFinite(Double.parseDouble(input.get("lat").toString()))||!Double.isFinite(Double.parseDouble(input.get("lon").toString()))||Math.abs(Double.parseDouble(input.get("lat").toString()))>90||Math.abs(Double.parseDouble(input.get("lon").toString()))>180) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid coordinates");
        validatePriceUnit(input);
    }
    @Transactional
    public Map<String,Object> update(UUID id,long version,Map<String,Object> input,UUID actor) {vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence.acquire(db,actor);
        return updateAtPriority(id,version,input,actor,ADMIN_PRIORITY);
    }
    @Transactional
    public Map<String,Object> updateAtPriority(UUID id,long version,Map<String,Object> input,UUID actor,int priority) {vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence.acquire(db,actor);
        input=aliases(input);
        var rows=db.queryForList("SELECT version FROM catalog.places WHERE place_id=? FOR UPDATE",id);
        if(rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Place unavailable");
        if(((Number)rows.getFirst().get("version")).longValue()!=version) throw new ResponseStatusException(HttpStatus.CONFLICT,"Version conflict");
        var allowed=Set.of("name_vi","name_en","description","address","price_min","price_max","price_unit","price_status","price_source_url","price_source_note","price_verified_at","currency","status","category_ids","tag_ids","amenity_ids","opening_hours","opening_exceptions","lat","lon","geographic_unit_id","media_keys","destination_ids");
        if(input.isEmpty()||!allowed.containsAll(input.keySet())) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Unsupported place fields");
        validatePriceUnit(input);
        String precedence=db.queryForObject("SELECT field_precedence::text FROM catalog.places WHERE place_id=?",String.class,id);Map<String,Integer> ranks;try{@SuppressWarnings("unchecked") Map<String,Integer> stored=json.readValue(precedence,Map.class);ranks=stored;}catch(Exception error){throw new IllegalStateException(error);}
        // While a primary offering is shown, an edit targets the place's own price, not the copied one.
        boolean ownPricingRestored = false;
        if (!Collections.disjoint(input.keySet(), PRICING_FIELDS)) {
            if (hasOwnPricing(id) && matchesCurrentPricing(input, place(id, false))) input.keySet().removeAll(PRICING_FIELDS);
            else ownPricingRestored = restoreOwnPricing(id);
        }
        var currentProtected=place(id,false);
        if (priority < ADMIN_PRIORITY) resetUnverifiedPricing(input, currentProtected);
        for(var field:input.entrySet())if(ranks.getOrDefault(field.getKey(),0)>priority&&!Objects.equals(json.valueToTree(field.getValue()),json.valueToTree(currentProtected.get(field.getKey()))))throw new ResponseStatusException(HttpStatus.CONFLICT,"PROTECTED_FIELD_CONFLICT");
        input.entrySet().removeIf(field->ranks.getOrDefault(field.getKey(),0)>priority);if(input.isEmpty()){if(ownPricingRestored)applyPrimaryPricing(id,primaryOffering(id));return place(id,false);}for(String field:input.keySet())ranks.put(field,priority);
        boolean pricingChanged = !Collections.disjoint(input.keySet(), PRICING_FIELDS);
        if (pricingChanged) {
            java.math.BigDecimal mergedMin = input.containsKey("price_min") ? parsePriceAmount(input.get("price_min")) : parsePriceAmount(currentProtected.get("price_min"));
            java.math.BigDecimal mergedMax = input.containsKey("price_max") ? parsePriceAmount(input.get("price_max")) : parsePriceAmount(currentProtected.get("price_max"));
            String mergedUnit = input.containsKey("price_unit") ? normalizeNullableText(input.get("price_unit")) : normalizeNullableText(currentProtected.get("price_unit"));
            String mergedUrl = input.containsKey("price_source_url") ? normalizeNullableText(input.get("price_source_url")) : normalizeNullableText(currentProtected.get("price_source_url"));
            String mergedNote = input.containsKey("price_source_note") ? normalizeNullableText(input.get("price_source_note")) : normalizeNullableText(currentProtected.get("price_source_note"));
            java.sql.Timestamp mergedVerifiedAt = input.containsKey("price_verified_at") ? parseVerifiedAt(input.get("price_verified_at")) : parseVerifiedAt(currentProtected.get("price_verified_at"));
            String mergedCurrency = input.containsKey("currency") ? Objects.toString(input.get("currency"), null) : Objects.toString(currentProtected.get("currency"), "VND");
            String mergedStatus = input.containsKey("price_status") ? Objects.toString(input.get("price_status"), null) : Objects.toString(currentProtected.get("price_status"), "UNKNOWN");
            if (mergedMin == null && mergedMax == null && !input.containsKey("price_status")) {
                mergedStatus = "UNKNOWN";
                input.put("price_status", "UNKNOWN");
            }
            validatePricingState(mergedMin, mergedMax, mergedUnit, mergedStatus, mergedCurrency, mergedUrl, mergedNote, mergedVerifiedAt);
            if (input.containsKey("price_min")) input.put("price_min", mergedMin);
            if (input.containsKey("price_max")) input.put("price_max", mergedMax);
            if (input.containsKey("price_unit")) input.put("price_unit", mergedUnit);
            if (input.containsKey("price_source_url")) input.put("price_source_url", mergedUrl);
            if (input.containsKey("price_source_note")) input.put("price_source_note", mergedNote);
            if (input.containsKey("price_verified_at")) input.put("price_verified_at", mergedVerifiedAt);
        }
        var assignments=new ArrayList<String>();var args=new ArrayList<Object>();
        for(var field:input.entrySet()){if(field.getKey().endsWith("_ids")||field.getKey().startsWith("opening_")||field.getKey().equals("lat")||field.getKey().equals("lon")||field.getKey().equals("media_keys"))continue;assignments.add(field.getKey()+"=?");args.add(field.getKey().equals("geographic_unit_id")?uuid(field.getValue()):field.getValue());}
        if(input.containsKey("lat")||input.containsKey("lon")){var current=place(id,false);double lat=((Number)input.getOrDefault("lat",current.get("lat"))).doubleValue(),lon=((Number)input.getOrDefault("lon",current.get("lon"))).doubleValue();if(!Double.isFinite(lat)||!Double.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid coordinates");assignments.add("location=ST_SetSRID(ST_MakePoint(?,?),4326)::geography");args.add(lon);args.add(lat);}
        assignments.add("version=version+1");
        if (pricingChanged) assignments.add("pricing_version=pricing_version+1");
        assignments.add("updated_at=now()");assignments.add("archived_at=CASE WHEN "+(input.containsKey("status")?"?":"status")+"='ARCHIVED' THEN coalesce(archived_at,now()) ELSE NULL END");if(input.containsKey("status"))args.add(input.get("status"));args.add(id);
        db.update("UPDATE catalog.places SET "+String.join(",",assignments)+" WHERE place_id=?",args.toArray());
        if(input.containsKey("name_vi")||input.containsKey("address")) db.update("UPDATE catalog.places SET search_document=catalog.place_search_document(name_vi,address) WHERE place_id=?",id);
        db.update("UPDATE catalog.places SET field_precedence=?::jsonb WHERE place_id=?",encode(ranks),id);
        if (ownPricingRestored) applyPrimaryPricing(id, primaryOffering(id));
        related(id,input);snapshot(id,actor,"UPDATE");if(input.containsKey("status")) emit("catalog.place.visibility-changed.v1",id,version+1,Map.of("place_id",id,"status",input.get("status"),"version",version+1));
        if (pricingChanged) emitPlacePricingChanged(id);
        return place(id,false);
    }
    public Map<String,Object> aliases(Map<String,Object> input){var result=new LinkedHashMap<>(input);if(result.containsKey("price")){Object priceVal=result.remove("price");result.putIfAbsent("price_min",priceVal);}for(var pair:Map.of("name","name_vi","latitude","lat","longitude","lon").entrySet())if(result.containsKey(pair.getKey())){result.put(pair.getValue(),result.remove(pair.getKey()));}for(String field:List.of("price_min","price_max"))if(result.get(field) instanceof String value&&!value.isBlank())result.put(field,new java.math.BigDecimal(value));return result;}
    private static final int ADMIN_PRIORITY = 4;
    /**
     * Shows the primary offering's price on the place, or the place's own price again once there is none (P3-3).
     * Pass null when the caller did not touch the primary offering.
     */
    @Transactional
    public void syncPrimaryOfferingPricing(UUID placeId, Map<String,Object> primaryOffering) {
        restoreOwnPricing(placeId);
        applyPrimaryPricing(placeId, primaryOffering != null ? primaryOffering : primaryOffering(placeId));
        db.update("UPDATE catalog.places SET pricing_version=pricing_version+1, updated_at=now() WHERE place_id=?", placeId);
        emitPlacePricingChanged(placeId);
    }
    private Map<String,Object> primaryOffering(UUID placeId) {
        var rows = db.queryForList("SELECT price_min, price_max, price_unit, price_status, price_source_url, price_source_note, price_verified_at FROM catalog.offerings WHERE place_id=? AND is_primary AND status='PUBLISHED' AND item_type<>'EVENT'", placeId);
        return rows.isEmpty() ? null : rows.getFirst();
    }
    private void applyPrimaryPricing(UUID placeId, Map<String,Object> primary) {
        if (primary == null) return;
        db.update("UPDATE catalog.places SET own_pricing=jsonb_build_object('price_min',price_min,'price_max',price_max,'price_unit',price_unit,'price_status',price_status,'price_source_url',price_source_url,'price_source_note',price_source_note,'price_verified_at',price_verified_at), price_min=?, price_max=?, price_unit=?, price_status=?, price_source_url=?, price_source_note=?, price_verified_at=? WHERE place_id=?",
                primary.get("price_min"), primary.get("price_max"), primary.get("price_unit"),
                Objects.toString(primary.get("price_status"), "UNKNOWN"),
                primary.get("price_source_url"), primary.get("price_source_note"),
                primary.get("price_verified_at"), placeId);
    }
    private boolean hasOwnPricing(UUID placeId) {
        return Boolean.TRUE.equals(db.queryForObject("SELECT own_pricing IS NOT NULL FROM catalog.places WHERE place_id=?", Boolean.class, placeId));
    }
    private boolean restoreOwnPricing(UUID placeId) {
        return db.update("UPDATE catalog.places SET price_min=(own_pricing->>'price_min')::numeric, price_max=(own_pricing->>'price_max')::numeric, price_unit=own_pricing->>'price_unit', price_status=own_pricing->>'price_status', price_source_url=own_pricing->>'price_source_url', price_source_note=own_pricing->>'price_source_note', price_verified_at=(own_pricing->>'price_verified_at')::timestamptz, own_pricing=NULL WHERE place_id=? AND own_pricing IS NOT NULL", placeId) > 0;
    }
    /** True when a form merely sends back the price it displayed. */
    private static boolean matchesCurrentPricing(Map<String,Object> input, Map<String,Object> current) {
        for (String field : PRICING_FIELDS) {
            if (!input.containsKey(field)) continue;
            Object sent = input.get(field), shown = current.get(field);
            boolean same = switch (field) {
                case "price_min", "price_max" -> sameAmount(parsePriceAmount(sent), parsePriceAmount(shown));
                case "price_verified_at" -> Objects.equals(parseVerifiedAt(sent), parseVerifiedAt(shown));
                default -> Objects.equals(normalizeNullableText(sent), normalizeNullableText(shown));
            };
            if (!same) return false;
        }
        return true;
    }
    private static boolean sameAmount(java.math.BigDecimal a, java.math.BigDecimal b) {
        return a == null || b == null ? a == b : a.compareTo(b) == 0;
    }
    /**
     * A new amount from a contribution, import or business request has no checked source, so it must not inherit
     * the verification of the amount it replaces (P3-4). Admin-verified prices stay guarded by field_precedence.
     */
    private static void resetUnverifiedPricing(Map<String,Object> input, Map<String,Object> current) {
        if (input.containsKey("price_status")) return;
        boolean minChanged = input.containsKey("price_min") && !sameAmount(parsePriceAmount(input.get("price_min")), parsePriceAmount(current.get("price_min")));
        boolean maxChanged = input.containsKey("price_max") && !sameAmount(parsePriceAmount(input.get("price_max")), parsePriceAmount(current.get("price_max")));
        if (!minChanged && !maxChanged) return;
        if ("UNKNOWN".equals(current.get("price_status"))) {
            // Nothing verified to protect; only drop a leftover maximum the new minimum has outgrown.
            var min = parsePriceAmount(input.get("price_min"));
            var max = parsePriceAmount(current.get("price_max"));
            if (min != null && max != null && !input.containsKey("price_max") && min.compareTo(max) > 0) input.put("price_max", null);
            return;
        }
        for (String field : List.of("price_min", "price_max", "price_unit", "price_source_url", "price_source_note", "price_verified_at")) {
            if (current.get(field) != null) input.putIfAbsent(field, null);
        }
        input.put("price_status", "UNKNOWN");
    }
    public void emitPlacePricingChanged(UUID placeId) {
        var placeRows = db.queryForList("SELECT place_id, pricing_version, currency, price_min, price_max, price_unit, price_status, price_source_url, price_verified_at FROM catalog.places WHERE place_id=?", placeId);
        if (placeRows.isEmpty()) return;
        var p = placeRows.getFirst();
        long pricingVersion = ((Number) p.get("pricing_version")).longValue();
        String currency = Objects.toString(p.get("currency"), "VND");
        var offers = db.queryForList("SELECT offering_id, is_primary, price_min, price_max, price_unit, price_status, price_source_url, price_verified_at FROM catalog.offerings WHERE place_id=? AND status='PUBLISHED' AND item_type<>'EVENT' AND price_status IN ('VERIFIED','FREE') AND currency=? ORDER BY is_primary DESC, offering_id", placeId, currency);
        boolean hasPrimaryOffering = offers.stream().anyMatch(o -> Boolean.TRUE.equals(o.get("is_primary")));
        var items = new ArrayList<Map<String,Object>>();
        for (var o : offers) {
            var item = new LinkedHashMap<String,Object>();
            item.put("offering_id", o.get("offering_id"));
            item.put("is_primary", Boolean.TRUE.equals(o.get("is_primary")));
            item.put("price_min", o.get("price_min"));
            item.put("price_max", o.get("price_max"));
            item.put("price_unit", o.get("price_unit"));
            item.put("price_status", o.get("price_status"));
            item.put("source_url", o.get("price_source_url"));
            item.put("verified_at", formatIso(o.get("price_verified_at")));
            items.add(item);
        }
        String placeStatus = Objects.toString(p.get("price_status"), "UNKNOWN");
        if (!hasPrimaryOffering && ("VERIFIED".equals(placeStatus) || "FREE".equals(placeStatus))
                && ("FREE".equals(placeStatus) || p.get("price_min") != null || p.get("price_max") != null)) {
            var item = new LinkedHashMap<String,Object>();
            item.put("offering_id", null);
            item.put("is_primary", true);
            item.put("price_min", p.get("price_min"));
            item.put("price_max", p.get("price_max"));
            item.put("price_unit", p.get("price_unit"));
            item.put("price_status", placeStatus);
            item.put("source_url", p.get("price_source_url"));
            item.put("verified_at", formatIso(p.get("price_verified_at")));
            items.add(item);
        }
        var payload = new LinkedHashMap<String,Object>();
        payload.put("place_id", placeId);
        payload.put("pricing_version", pricingVersion);
        payload.put("currency", currency);
        payload.put("items", items);
        emit("catalog.place.pricing.changed.v1", placeId, pricingVersion, payload);
    }
    private static String formatIso(Object value) {
        if (value == null) return null;
        if (value instanceof java.sql.Timestamp ts) return ts.toInstant().toString();
        if (value instanceof java.time.OffsetDateTime odt) return odt.toInstant().toString();
        return value.toString();
    }
    private void related(UUID id,Map<String,Object> input){
        if(input.containsKey("geographic_unit_id")&&db.queryForObject("SELECT count(*) FROM catalog.geographic_units WHERE geographic_unit_id=? AND status='ACTIVE' AND valid_from<=current_date AND (valid_to IS NULL OR valid_to>=current_date)",Integer.class,uuid(input.get("geographic_unit_id")))!=1)throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Active effective geographic unit required");
        if(input.containsKey("destination_ids")){var desired=new HashSet<>((List<?>)input.get("destination_ids"));var actual=((List<?>)place(id,false).get("destination_ids")).stream().map(Object::toString).collect(java.util.stream.Collectors.toSet());if(!actual.containsAll(desired.stream().map(Object::toString).toList()))throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Destination geographic scope mismatch");}
        if(input.containsKey("media_keys")){db.update("DELETE FROM catalog.place_media WHERE place_id=?",id);int rank=0;for(Object key:(List<?>)input.get("media_keys")){var assets=db.queryForList("SELECT media_id FROM catalog.media_assets WHERE object_key=? AND moderation_status='APPROVED' AND object_key NOT LIKE 'private/%'",key);if(assets.isEmpty())throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Approved public media required");db.update("INSERT INTO catalog.place_media(place_id,media_id,sort_order) VALUES(?,?,?)",id,assets.getFirst().get("media_id"),rank++);}}

        for(var link:Map.of("category_ids","category","tag_ids","tag","amenity_ids","amenity").entrySet())if(input.containsKey(link.getKey())){String table=switch(link.getValue()){case "category"->"place_categories";case "amenity"->"place_amenities";default->"place_tags";};String foreign=link.getValue()+"_id";db.update("DELETE FROM catalog."+table+" WHERE place_id=?",id);for(Object value:(List<?>)input.get(link.getKey())){String target=link.getValue().equals("category")?"categories":link.getValue().equals("amenity")?"amenities":"tags";if(db.queryForObject("SELECT count(*) FROM catalog."+target+" WHERE "+foreign+"=? AND active",Integer.class,uuid(value))!=1)throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Active taxonomy required");db.update("INSERT INTO catalog."+table+"(place_id,"+foreign+") VALUES(?,?)",id,uuid(value));}}
        if(input.containsKey("opening_hours")){db.update("DELETE FROM catalog.opening_hours WHERE place_id=?",id);for(Object value:(List<?>)input.get("opening_hours")){@SuppressWarnings("unchecked")Map<String,Object> hour=(Map<String,Object>)value;String open=Objects.toString(hour.getOrDefault("open_time",hour.get("open"))),close=Objects.toString(hour.getOrDefault("close_time",hour.get("close")));int offset=hour.containsKey("end_day_offset")?((Number)hour.get("end_day_offset")).intValue():Boolean.TRUE.equals(hour.get("overnight"))?1:0;duration(open,close,offset);db.update("INSERT INTO catalog.opening_hours(opening_hour_id,place_id,day_of_week,open_time,close_time,end_day_offset,valid_from,valid_to) VALUES(?,?,?,?::time,?::time,?,?::date,?::date)",UUID.randomUUID(),id,hour.getOrDefault("day_of_week",hour.get("weekday")),open,close,offset,hour.getOrDefault("valid_from","1970-01-01"),hour.get("valid_to"));}}
        if(input.containsKey("opening_exceptions")){db.update("DELETE FROM catalog.opening_exceptions WHERE place_id=?",id);var closed=new HashSet<String>();var opened=new HashSet<String>();for(Object value:(List<?>)input.get("opening_exceptions")){@SuppressWarnings("unchecked")Map<String,Object> exception=(Map<String,Object>)value;String date=exception.get("local_date").toString();boolean isClosed=Boolean.TRUE.equals(exception.get("is_closed"));if(isClosed)closed.add(date);else opened.add(date);if(closed.contains(date)&&opened.contains(date))throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Closed holiday cannot contain open shifts");int offset=((Number)exception.getOrDefault("end_day_offset",0)).intValue();if(!isClosed)duration(exception.get("open_time").toString(),exception.get("close_time").toString(),offset);db.update("INSERT INTO catalog.opening_exceptions(exception_id,place_id,local_date,is_closed,open_time,close_time,end_day_offset,reason) VALUES(?,?,?::date,?,?::time,?::time,?,?)",UUID.randomUUID(),id,date,isClosed,exception.get("open_time"),exception.get("close_time"),offset,exception.get("reason"));}}
    }
    private void duration(String open,String close,int offset){long seconds=java.time.LocalTime.parse(close).toSecondOfDay()-java.time.LocalTime.parse(open).toSecondOfDay()+offset*86400L;if(offset<0||offset>1||seconds<=0||seconds>86400)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Opening shift must be 0..24 hours");}
    public void recordSnapshotAndEmit(UUID id, UUID actor, String reason, Map<String,Object> full) {
        long version=((Number)full.get("version")).longValue();
        db.update("INSERT INTO catalog.place_versions(place_version_id,place_id,version_no,snapshot,reason,created_by) VALUES(?,?,?,?::jsonb,?,?)",UUID.randomUUID(),id,version,encode(full),reason,actor);
        db.update("INSERT INTO catalog.audit_logs(audit_id,actor_id,actor_type,entity_type,entity_id,action,new_value) VALUES(?,?,'USER','place',?,?,?::jsonb)",UUID.randomUUID(),actor,id.toString(),reason,encode(full));
        emit("catalog.place.upserted.v1",id,version,full);
    }
    /**
     * 3-way field-level conflict check using immutable catalog.place_versions snapshots (no migration).
     * Returns actual version when none of the incoming fields changed between expectedVersion and actual,
     * otherwise throws 409 CONFLICT.
     */
    public long resolveRebaseableVersion(UUID placeId, long expectedVersion, Map<String,Object> incomingFields) {
        var rows=db.queryForList("SELECT version FROM catalog.places WHERE place_id=? FOR UPDATE",Long.class,placeId);
        if(rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Place unavailable");
        long actual=rows.getFirst();
        if(expectedVersion==actual) return actual;
        if(expectedVersion<=0||expectedVersion>actual||incomingFields==null||incomingFields.isEmpty())
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Version conflict");
        var snapRows=db.queryForList("SELECT snapshot::text FROM catalog.place_versions WHERE place_id=? AND version_no=?",String.class,placeId,expectedVersion);
        if(snapRows.isEmpty()) throw new ResponseStatusException(HttpStatus.CONFLICT,"Version conflict");
        Map<String,Object> base;
        try{@SuppressWarnings("unchecked") Map<String,Object> parsed=json.readValue(snapRows.getFirst(),Map.class);base=parsed;}
        catch(Exception error){throw new ResponseStatusException(HttpStatus.CONFLICT,"Version conflict");}
        var current=place(placeId,false);
        String baseStatus=Objects.toString(base.get("status"),"");
        String currentStatus=Objects.toString(current.get("status"),"");
        if(!baseStatus.equals(currentStatus)&&Set.of("ARCHIVED","REJECTED").contains(currentStatus))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Version conflict");
        var normalized=aliases(incomingFields);
        for(String key:normalized.keySet()){
            var baseVal=base.get(key)==null?com.fasterxml.jackson.databind.node.NullNode.instance:json.valueToTree(base.get(key));
            var currVal=current.get(key)==null?com.fasterxml.jackson.databind.node.NullNode.instance:json.valueToTree(current.get(key));
            if(!baseVal.equals(currVal)) throw new ResponseStatusException(HttpStatus.CONFLICT,"Version conflict");
        }
        return actual;
    }
    private void snapshot(UUID id,UUID actor,String reason) {
        recordSnapshotAndEmit(id,actor,reason,place(id,false));
    }
    public void emit(String type,UUID id,long version,Object payload) {
        String aggregate=type.startsWith("catalog.category.")?"category":type.startsWith("catalog.destination.")?"destination":type.startsWith("catalog.festival.")?"festival":type.startsWith("catalog.business-claim.")?"claim":type.startsWith("catalog.contribution.")?"contribution":type.startsWith("catalog.place-import.")?"import":type.startsWith("domain.")?"deletion":"place";
        if(payload instanceof Map<?,?> original){var selected=new LinkedHashMap<String,Object>();List<String> fields=switch(type){case "catalog.place.upserted.v1"->List.of("place_id","name","status","version","latitude","longitude","category_ids","tag_ids","amenity_ids","geographic_unit_id","destination_ids","price","currency","opening_hours","media_keys","source_version");case "catalog.category.changed.v1"->List.of("category_id","name","active","version");case "catalog.destination.changed.v1"->List.of("destination_id","name","status","geographic_unit_ids","version");default->List.of();};if(!fields.isEmpty()){for(String field:fields)selected.put(field,original.get(field));if(type.equals("catalog.category.changed.v1")){selected.put("name",original.getOrDefault("name",null)==null?original.get("name_vi"):original.get("name"));selected.put("version",version);}if(type.equals("catalog.destination.changed.v1")){selected.put("name",original.get("name_vi"));selected.put("status","PUBLISHED".equals(original.get("status"))?"ACTIVE":"INACTIVE");selected.put("geographic_unit_ids",db.queryForList("SELECT geographic_unit_id FROM catalog.destination_geo WHERE destination_id=? ORDER BY geographic_unit_id",UUID.class,id));}payload=selected;}}
        UUID event=UUID.randomUUID();var envelope=new LinkedHashMap<String,Object>();envelope.put("event_id",event);envelope.put("event_type",type);envelope.put("schema_version",1);envelope.put("aggregate_type",aggregate);envelope.put("aggregate_id",id);envelope.put("aggregate_version",version);envelope.put("occurred_at",Instant.now().toString());envelope.put("producer","catalog");envelope.put("correlation_id",UUID.randomUUID());envelope.put("causation_id",null);envelope.put("traceparent","00-"+UUID.randomUUID().toString().replace("-","")+"-"+UUID.randomUUID().toString().replace("-","").substring(0,16)+"-01");envelope.put("payload",payload);
        db.update("INSERT INTO catalog.outbox_events(event_id,aggregate_type,aggregate_id,aggregate_version,event_type,payload) VALUES(?,?,?,?,?,?::jsonb)",event,aggregate,id.toString(),version,type,encode(envelope));
    }
    @Transactional
    public boolean rating(UUID event,Map<String,Object> payload) {vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence.acquireAuthenticated(db);
        if(db.update("INSERT INTO catalog.inbox_events(consumer_name,event_id) VALUES('rating',?) ON CONFLICT DO NOTHING",event)==0)return false;
        db.update("INSERT INTO catalog.place_rating_summary(place_id,review_count,rating_sum,source_version,as_of) VALUES(?,?,?,?,?::timestamptz) ON CONFLICT(place_id) DO UPDATE SET review_count=excluded.review_count,rating_sum=excluded.rating_sum,source_version=excluded.source_version,as_of=excluded.as_of WHERE excluded.source_version>catalog.place_rating_summary.source_version",uuid(payload.get("place_id")),payload.get("count"),payload.get("sum"),payload.get("version"),payload.get("as_of"));return true;
    }
    public List<Map<String,Object>> taxonomy(String kind) {
        if(!Set.of("categories","tags","amenities","destinations","geographic_units").contains(kind))throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return db.queryForList("SELECT * FROM catalog."+kind+(kind.equals("categories")?" WHERE active":kind.equals("destinations")?" WHERE status='PUBLISHED'":""));
    }
    public List<Map<String,Object>> adminList(){return hydratePlaces(db.queryForList("SELECT p.*, ST_Y(location::geometry) lat, ST_X(location::geometry) lon, r.review_count, r.rating_avg FROM catalog.places p LEFT JOIN catalog.place_rating_summary r USING(place_id) WHERE p.status IN ('DRAFT','PUBLISHED','HIDDEN','ARCHIVED') ORDER BY p.place_id"));}
    /** Internal ML lineage is read from this service's audited import versions, never another database. */
    public List<Map<String,Object>> featureSnapshot(){
        var list = adminList();
        if (list.isEmpty()) return list;
        UUID[] ids = list.stream().map(row -> (UUID) row.get("place_id")).toArray(UUID[]::new);
        var sources = new HashMap<UUID, Object>();
        for (var r : queryUuidArray(db, "SELECT DISTINCT ON (place_id) place_id, source_id FROM catalog.place_versions WHERE place_id = ANY(?) AND source_id IS NOT NULL ORDER BY place_id, version_no DESC", ids)) {
            sources.put((UUID) r.get("place_id"), r.get("source_id"));
        }
        return list.stream().map(row -> {
            var feature = new LinkedHashMap<>(vn.smarttravel.catalog.shared.web.Representations.place(row));
            Object sourceId = sources.get(row.get("place_id"));
            if (sourceId != null) feature.put("source_id", sourceId);
            return (Map<String,Object>) feature;
        }).toList();
    }
    public List<Map<String,Object>> candidates(Map<String,Object> body){return hydratePlaces(db.queryForList("SELECT p.*, ST_Y(location::geometry) lat, ST_X(location::geometry) lon, r.review_count, r.rating_avg FROM catalog.places p LEFT JOIN catalog.place_rating_summary r USING(place_id) WHERE p.status='PUBLISHED' AND (p.search_document @@ plainto_tsquery('simple',?) OR ST_DWithin(p.location,ST_SetSRID(ST_MakePoint(?,?),4326)::geography,1000)) ORDER BY p.place_id LIMIT 100",normalize(body.get("name").toString()),body.get("longitude"),body.get("latitude")));}
}
