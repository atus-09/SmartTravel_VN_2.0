package vn.smarttravel.catalog.taxonomy.repository;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import vn.smarttravel.catalog.places.repository.CatalogRepository;

@Repository
public class TaxonomyRepository {
    private final JdbcTemplate db;private final CatalogRepository events;
    public TaxonomyRepository(JdbcTemplate db,CatalogRepository events){this.db=db;this.events=events;}
    private String table(String kind){if(!Set.of("categories","tags","amenities","destinations","geographic-units").contains(kind))throw new ResponseStatusException(HttpStatus.NOT_FOUND);return kind.replace('-','_');}
    private String key(String kind){return switch(kind){case "categories"->"category_id";case "tags"->"tag_id";case "amenities"->"amenity_id";case "destinations"->"destination_id";default->"geographic_unit_id";};}
    public List<Map<String,Object>> list(String kind){
        var rows = db.queryForList("SELECT * FROM catalog."+table(kind)+" ORDER BY "+key(kind));
        if (rows.isEmpty()) return rows;
        if (kind.equals("destinations") || kind.equals("geographic-units")) {
            String keyCol = key(kind);
            var byId = new LinkedHashMap<UUID, Map<String,Object>>();
            String childField = kind.equals("destinations") ? "geographic_unit_ids" : "aliases";
            for (var row : rows) {
                row.put(childField, new ArrayList<>());
                byId.put((UUID) row.get(keyCol), row);
            }
            UUID[] ids = byId.keySet().toArray(UUID[]::new);
            if (kind.equals("destinations")) {
                for (var r : CatalogRepository.queryUuidArray(db, "SELECT destination_id, geographic_unit_id FROM catalog.destination_geo WHERE destination_id = ANY(?) ORDER BY destination_id, geographic_unit_id", ids)) {
                    @SuppressWarnings("unchecked") var list = (List<UUID>) byId.get((UUID) r.get("destination_id")).get("geographic_unit_ids");
                    list.add((UUID) r.get("geographic_unit_id"));
                }
                for (var row : rows) row.put("aliases", new ArrayList<String>());
                for (var r : CatalogRepository.queryUuidArray(db, "SELECT destination_id, alias FROM catalog.destination_aliases WHERE destination_id = ANY(?) ORDER BY destination_id, normalized_alias", ids)) {
                    @SuppressWarnings("unchecked") var list = (List<String>) byId.get((UUID) r.get("destination_id")).get("aliases");
                    list.add((String) r.get("alias"));
                }
            } else {
                for (var r : CatalogRepository.queryUuidArray(db, "SELECT geographic_unit_id, alias FROM catalog.geographic_aliases WHERE geographic_unit_id = ANY(?) ORDER BY geographic_unit_id, normalized_alias", ids)) {
                    @SuppressWarnings("unchecked") var list = (List<String>) byId.get((UUID) r.get("geographic_unit_id")).get("aliases");
                    list.add((String) r.get("alias"));
                }
            }
        }
        return rows;
    }
    public Map<String,Object> get(String kind,UUID id){var rows=db.queryForList("SELECT * FROM catalog."+table(kind)+" WHERE "+key(kind)+"=?",id);if(rows.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND);var row=rows.getFirst();if(kind.equals("destinations")){row.put("geographic_unit_ids",db.queryForList("SELECT geographic_unit_id FROM catalog.destination_geo WHERE destination_id=? ORDER BY geographic_unit_id",UUID.class,id));row.put("aliases",db.queryForList("SELECT alias FROM catalog.destination_aliases WHERE destination_id=? ORDER BY normalized_alias",String.class,id));}if(kind.equals("geographic-units"))row.put("aliases",db.queryForList("SELECT alias FROM catalog.geographic_aliases WHERE geographic_unit_id=? ORDER BY normalized_alias",String.class,id));return row;}
    private UUID optionalId(Object value){return value==null?null:UUID.fromString(value.toString());}
    private void parent(String kind,UUID id,UUID parent){
        if(parent==null)return;if(id.equals(parent))throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Hierarchy cycle");String table=table(kind),key=key(kind);get(kind,parent);
        Boolean cycle=db.queryForObject("WITH RECURSIVE ancestors AS (SELECT "+key+",parent_id FROM catalog."+table+" WHERE "+key+"=? UNION SELECT u."+key+",u.parent_id FROM catalog."+table+" u JOIN ancestors a ON a.parent_id=u."+key+") SELECT EXISTS(SELECT 1 FROM ancestors WHERE "+key+"=?)",Boolean.class,parent,id);if(Boolean.TRUE.equals(cycle))throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Hierarchy cycle");
    }
    private void lockHierarchy(String kind){db.execute("SELECT pg_advisory_xact_lock("+(kind.equals("categories")?8240101:8240102)+")");}
    @Transactional public Map<String,Object> create(String kind,Map<String,Object> body,UUID actor){vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence.acquire(db,actor);
        body=new LinkedHashMap<>(body);Object rawCode=body.get("code");String normalizedCode=rawCode==null?"":rawCode.toString().trim();if(normalizedCode.isEmpty())body.put("code",UUID.randomUUID().toString());else{if(normalizedCode.length()>64)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid code");body.put("code",normalizedCode);}if(kind.equals("geographic-units")){body.putIfAbsent("unit_type",body.get("level"));body.putIfAbsent("valid_from",java.time.LocalDate.now().toString());}table(kind);UUID id=body.containsKey("id")?UUID.fromString(body.get("id").toString()):UUID.randomUUID();String name=Objects.toString(body.getOrDefault("name_vi",body.get("name")),"").trim();if(name.isBlank()||name.length()>1024)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid name");UUID parent=optionalId(body.get("parent_id"));
        switch(kind){
            case "categories"->{lockHierarchy(kind);parent(kind,id,parent);db.update("INSERT INTO catalog.categories(category_id,parent_id,code,name_vi,name_en,active) VALUES(?,?,?,?,?,?)",id,parent,body.get("code"),name,body.get("name_en"),body.getOrDefault("active",true));events.emit("catalog.category.changed.v1",id,1,Map.of("category_id",id,"active",body.getOrDefault("active",true),"name",name));}
            case "tags","amenities"->db.update("INSERT INTO catalog."+table(kind)+"("+key(kind)+",code,name_vi,name_en,active) VALUES(?,?,?,?,?)",id,body.get("code"),name,body.get("name_en"),body.getOrDefault("active",true));
            case "destinations"->{db.update("INSERT INTO catalog.destinations(destination_id,name_vi,name_en,destination_type,summary,status) VALUES(?,?,?,?,?,?)",id,name,body.get("name_en"),body.getOrDefault("destination_type","REGION"),body.get("summary"),body.getOrDefault("status","PUBLISHED"));memberships(id,body);destinationAliases(id,body);events.emit("catalog.destination.changed.v1",id,1,get(kind,id));}
            default->{lockHierarchy(kind);parent(kind,id,parent);Object from=body.get("valid_from"),to=body.get("valid_to");if(from==null)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"valid_from required");
                Integer overlaps=db.queryForObject("SELECT count(*) FROM catalog.geographic_units WHERE unit_type=? AND code=? AND daterange(valid_from,valid_to,'[]') && daterange(?::date,?::date,'[]')",Integer.class,body.get("unit_type"),body.get("code"),from,to);if(overlaps>0)throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Effective date overlap");
                if(parent!=null){Integer valid=db.queryForObject("SELECT count(*) FROM catalog.geographic_units WHERE geographic_unit_id=? AND valid_from<=?::date AND (valid_to IS NULL OR (?::date IS NOT NULL AND valid_to>=?::date))",Integer.class,parent,from,to,to);if(valid==0)throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Parent effective dates mismatch");}
                db.update("INSERT INTO catalog.geographic_units(geographic_unit_id,parent_id,unit_type,code,name_vi,name_en,version,valid_from,valid_to,status) VALUES(?,?,?,?,?,?,?,?::date,?::date,?)",id,parent,body.get("unit_type"),body.get("code"),name,body.get("name_en"),body.getOrDefault("version",1),from,to,body.getOrDefault("status","ACTIVE"));
            }
        }
        if(kind.equals("geographic-units")&&body.containsKey("aliases"))for(Object alias:(List<?>)body.get("aliases"))db.update("INSERT INTO catalog.geographic_aliases(alias_id,geographic_unit_id,alias,normalized_alias,valid_from) VALUES(?,?,?,?,current_date)",UUID.randomUUID(),id,alias,CatalogRepository.normalize(alias.toString()));return get(kind,id);
    }
    private void memberships(UUID destination,Map<String,Object> body){if(body.containsKey("geographic_unit_ids")){db.update("DELETE FROM catalog.destination_geo WHERE destination_id=?",destination);for(Object id:(List<?>)body.get("geographic_unit_ids"))db.update("INSERT INTO catalog.destination_geo(destination_id,geographic_unit_id) VALUES(?,?)",destination,UUID.fromString(id.toString()));}}
    private void destinationAliases(UUID destination,Map<String,Object> body){
        if(!body.containsKey("aliases"))return;
        db.update("DELETE FROM catalog.destination_aliases WHERE destination_id=?",destination);
        Object raw=body.get("aliases");
        if(raw instanceof List<?> list){
            for(Object item:list){
                if(item==null)continue;
                String alias=item.toString().trim();
                if(alias.isEmpty())continue;
                String norm=CatalogRepository.normalize(alias);
                db.update("INSERT INTO catalog.destination_aliases(alias_id,destination_id,alias,normalized_alias,language) VALUES(?,?,?,?,'vi') ON CONFLICT (destination_id, normalized_alias, language) DO NOTHING",UUID.randomUUID(),destination,alias,norm);
            }
        }
    }
    private java.time.LocalDate parseDateField(Object value, String field){
        if(value==null)return null;
        try{return java.time.LocalDate.parse(value.toString().trim());}
        catch(Exception e){throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid "+field);}
    }
    @Transactional public Map<String,Object> update(String kind,UUID id,Long expected,Map<String,Object> body,UUID actor){vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence.acquire(db,actor);
        if(kind.equals("categories")||kind.equals("geographic-units"))lockHierarchy(kind);var current=get(kind,id);
        if(kind.equals("geographic-units")){
            if(expected==null)throw new ResponseStatusException(HttpStatus.valueOf(428));
            if(((Number)current.get("version")).longValue()!=expected)throw new ResponseStatusException(HttpStatus.CONFLICT);
            UUID parent=body.containsKey("parent_id")?optionalId(body.get("parent_id")):(UUID)current.get("parent_id");
            parent(kind,id,parent);
            String nextType=Objects.toString(body.getOrDefault("unit_type",body.getOrDefault("level",current.get("unit_type"))),"").trim();
            String nextCode=body.containsKey("code")?Objects.toString(body.get("code"),"").trim():Objects.toString(current.get("code"),"");
            if(nextCode.isEmpty()||nextCode.length()>64)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid code");
            String nextStatus=body.containsKey("status")?Objects.toString(body.get("status"),"").trim():Objects.toString(current.get("status"),"ACTIVE");
            if(!Set.of("ACTIVE","RETIRED").contains(nextStatus))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid status");
            java.time.LocalDate nextFrom=body.containsKey("valid_from")?parseDateField(body.get("valid_from"),"valid_from"):parseDateField(current.get("valid_from"),"valid_from");
            if(nextFrom==null)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"valid_from required");
            java.time.LocalDate nextTo=body.containsKey("valid_to")?parseDateField(body.get("valid_to"),"valid_to"):parseDateField(current.get("valid_to"),"valid_to");
            if(nextTo!=null&&nextTo.isBefore(nextFrom))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"valid_to must be >= valid_from");
            Integer overlaps=db.queryForObject("SELECT count(*) FROM catalog.geographic_units WHERE geographic_unit_id<>? AND unit_type=? AND code=? AND daterange(valid_from,valid_to,'[]') && daterange(?::date,?::date,'[]')",Integer.class,id,nextType,nextCode,nextFrom.toString(),nextTo==null?null:nextTo.toString());
            if(overlaps>0)throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Effective date overlap");
            if(parent!=null){
                Integer validParent=db.queryForObject("SELECT count(*) FROM catalog.geographic_units WHERE geographic_unit_id=? AND valid_from<=?::date AND (valid_to IS NULL OR (?::date IS NOT NULL AND valid_to>=?::date))",Integer.class,parent,nextFrom.toString(),nextTo==null?null:nextTo.toString(),nextTo==null?null:nextTo.toString());
                if(validParent==0)throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Parent effective dates mismatch");
            }
            if(body.containsKey("valid_from")||body.containsKey("valid_to")){
                Integer badChildren=db.queryForObject("SELECT count(*) FROM catalog.geographic_units WHERE parent_id=? AND (valid_from<?::date OR (?::date IS NOT NULL AND (valid_to IS NULL OR valid_to>?::date)))",Integer.class,id,nextFrom.toString(),nextTo==null?null:nextTo.toString(),nextTo==null?null:nextTo.toString());
                if(badChildren>0)throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Child effective dates mismatch");
            }
            db.update("INSERT INTO catalog.geographic_aliases(alias_id,geographic_unit_id,alias,normalized_alias,valid_from) VALUES(?,?,?,?,current_date) ON CONFLICT DO NOTHING",UUID.randomUUID(),id,current.get("name_vi"),CatalogRepository.normalize(current.get("name_vi").toString()));
            db.update("UPDATE catalog.geographic_units SET name_vi=coalesce(?,name_vi),parent_id=?,unit_type=?,code=?,status=?,valid_from=?::date,valid_to=?::date,version=version+1 WHERE geographic_unit_id=?",body.get("name"),parent,nextType,nextCode,nextStatus,nextFrom.toString(),nextTo==null?null:nextTo.toString(),id);
            if(body.containsKey("aliases"))for(Object alias:(List<?>)body.get("aliases"))db.update("INSERT INTO catalog.geographic_aliases(alias_id,geographic_unit_id,alias,normalized_alias,valid_from) VALUES(?,?,?,?,current_date) ON CONFLICT DO NOTHING",UUID.randomUUID(),id,alias,CatalogRepository.normalize(alias.toString()));
            return get(kind,id);
        }
        if(kind.equals("destinations")){if(expected==null)throw new ResponseStatusException(HttpStatus.valueOf(428));if(db.update("UPDATE catalog.destinations SET name_vi=coalesce(?,name_vi),summary=coalesce(?,summary),status=coalesce(?,status),version=version+1,updated_at=now() WHERE destination_id=? AND version=?",body.getOrDefault("name_vi",body.get("name")),body.get("summary"),body.get("status"),id,expected)==0)throw new ResponseStatusException(HttpStatus.CONFLICT);memberships(id,body);destinationAliases(id,body);events.emit("catalog.destination.changed.v1",id,expected+1,get(kind,id));}
        else{if(expected!=null&&db.update("UPDATE catalog."+table(kind)+" SET version=version+1 WHERE "+key(kind)+"=? AND version=?",id,expected)!=1)throw new ResponseStatusException(HttpStatus.CONFLICT);if(expected==null)db.update("UPDATE catalog."+table(kind)+" SET version=version+1 WHERE "+key(kind)+"=?",id);if(kind.equals("categories")&&body.containsKey("parent_id")){UUID parent=optionalId(body.get("parent_id"));parent(kind,id,parent);db.update("UPDATE catalog.categories SET parent_id=? WHERE category_id=?",parent,id);}if(body.containsKey("name")||body.containsKey("name_vi"))db.update("UPDATE catalog."+table(kind)+" SET name_vi=? WHERE "+key(kind)+"=?",body.getOrDefault("name_vi",body.get("name")),id);if(body.containsKey("active"))db.update("UPDATE catalog."+table(kind)+" SET active=? WHERE "+key(kind)+"=?",body.get("active"),id);if(kind.equals("categories")){if(body.containsKey("active"))db.update("UPDATE catalog.categories SET active=? WHERE category_id=?",body.get("active"),id);events.emit("catalog.category.changed.v1",id,((Number)get(kind,id).get("version")).longValue(),get(kind,id));}}
        return get(kind,id);
    }
    @Transactional public void delete(String kind,UUID id,Long expected,UUID actor){vn.smarttravel.catalog.infrastructure.persistence.repository.UserMutationFence.acquire(db,actor);if(kind.equals("categories"))update(kind,id,expected,Map.of("active",false),actor);else if(kind.equals("destinations"))update(kind,id,expected,Map.of("status","ARCHIVED"),actor);else if(kind.equals("geographic-units")){get(kind,id);if(expected==null)throw new ResponseStatusException(HttpStatus.valueOf(428));if(db.update("UPDATE catalog.geographic_units SET status='RETIRED',version=version+1 WHERE geographic_unit_id=? AND version=?",id,expected)!=1)throw new ResponseStatusException(HttpStatus.CONFLICT);}else update(kind,id,expected,Map.of("active",false),actor);}
}
