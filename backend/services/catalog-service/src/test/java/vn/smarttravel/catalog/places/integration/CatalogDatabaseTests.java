package vn.smarttravel.catalog.places.integration;

import java.util.*;
import java.util.concurrent.*;
import javax.sql.DataSource;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.flywaydb.core.Flyway;
import org.springframework.context.annotation.*;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import vn.smarttravel.catalog.places.repository.CatalogRepository;
import vn.smarttravel.catalog.places.repository.BusinessRepository;
import vn.smarttravel.catalog.taxonomy.repository.TaxonomyRepository;
import vn.smarttravel.catalog.offerings.repository.OfferingRepository;
import vn.smarttravel.catalog.infrastructure.persistence.repository.IdempotencyRepository;
import static org.assertj.core.api.Assertions.*;

@EnabledIfEnvironmentVariable(named="CATALOG_DB_TESTS",matches="true")
class CatalogDatabaseTests {
    static AnnotationConfigApplicationContext context;
    static com.sun.net.httpserver.HttpServer policyStub;static volatile boolean policyDown;static volatile String policyStatus="PERMITTED";static UUID source=UUID.randomUUID();
    static JdbcTemplate db;static CatalogRepository places;static BusinessRepository business;
    static final UUID USER=UUID.fromString("10000000-0000-0000-0000-000000000001");
    static final UUID OTHER=UUID.fromString("10000000-0000-0000-0000-000000000002");
    static final UUID GEO=UUID.fromString("20000000-0000-0000-0000-000000000001");
    @Configuration @EnableTransactionManagement static class Config {
        @Bean DataSource dataSource(){return new DriverManagerDataSource(System.getenv("DB_URL"),System.getenv("DB_USER"),System.getenv("DB_PASSWORD"));}
        @Bean JdbcTemplate jdbc(DataSource data){return new JdbcTemplate(data);}
        @Bean DataSourceTransactionManager transactionManager(DataSource data){return new DataSourceTransactionManager(data);}
        @Bean ObjectMapper json(){return new ObjectMapper().findAndRegisterModules();}
        @Bean CatalogRepository places(JdbcTemplate db,ObjectMapper json){return new CatalogRepository(db,json);}
        @Bean BusinessRepository business(JdbcTemplate db,CatalogRepository places,ObjectMapper json){return new BusinessRepository(db,places,json);}
        @Bean TaxonomyRepository taxonomy(JdbcTemplate db,CatalogRepository places){return new TaxonomyRepository(db,places);}
        @Bean OfferingRepository offerings(JdbcTemplate db,CatalogRepository places){return new OfferingRepository(db,places);}
        @Bean vn.smarttravel.catalog.offerings.repository.FestivalRepository festivals(JdbcTemplate db,OfferingRepository offerings){return new vn.smarttravel.catalog.offerings.repository.FestivalRepository(db,offerings);}
        @Bean vn.smarttravel.catalog.places.repository.PlaceSourceRefRepository placeSourceRefs(JdbcTemplate db){return new vn.smarttravel.catalog.places.repository.PlaceSourceRefRepository(db);}
        @Bean vn.smarttravel.catalog.media.repository.MediaRepository mediaRepo(JdbcTemplate db){return new vn.smarttravel.catalog.media.repository.MediaRepository(db);}
        @Bean vn.smarttravel.catalog.media.service.MediaService mediaService(vn.smarttravel.catalog.media.repository.MediaRepository repo){return new vn.smarttravel.catalog.media.service.MediaService(repo,System.getProperty("java.io.tmpdir")+"/smarttravel-catalog-dbtest-media-"+UUID.randomUUID(),"http://127.0.0.1:1");}
        @Bean vn.smarttravel.catalog.infrastructure.events.client.SourcePolicyClient policy(){return new vn.smarttravel.catalog.infrastructure.events.client.SourcePolicyClient("http://127.0.0.1:"+policyStub.getAddress().getPort(),"fixture",vn.smarttravel.catalog.shared.http.WorkloadTokens.disabled());}
        @Bean vn.smarttravel.catalog.infrastructure.events.repository.EventRepository events(JdbcTemplate db,CatalogRepository places,IdempotencyRepository idempotency,vn.smarttravel.catalog.infrastructure.events.client.SourcePolicyClient policy,ObjectMapper json,DataSourceTransactionManager manager){return new vn.smarttravel.catalog.infrastructure.events.repository.EventRepository(db,places,idempotency,policy,json,manager);}
        @Bean IdempotencyRepository idempotency(JdbcTemplate db,ObjectMapper json){return new IdempotencyRepository(db,json);}
    }
    @BeforeAll static void setup()throws Exception{policyStub=com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1",0),0);policyStub.createContext("/",exchange->{var response=new ObjectMapper().writeValueAsBytes(Map.of("source_id",source.toString(),"status",policyStatus,"allow_storage",policyStatus.equals("PERMITTED"),"source_version",1));exchange.getResponseHeaders().set("Content-Type","application/json");exchange.sendResponseHeaders(policyDown?503:200,response.length);exchange.getResponseBody().write(response);exchange.close();});policyStub.start();
        Flyway.configure().dataSource(System.getenv("DB_URL"),System.getenv("DB_MIGRATION_USER"),System.getenv("DB_MIGRATION_PASSWORD")).load().migrate();
        context=new AnnotationConfigApplicationContext(Config.class);db=context.getBean(JdbcTemplate.class);places=context.getBean(CatalogRepository.class);business=context.getBean(BusinessRepository.class);
        db.update("INSERT INTO catalog.geographic_units(geographic_unit_id,unit_type,code,name_vi,version,valid_from,status) VALUES(?,'PROVINCE','fixture','Hồ Chí Minh',1,'2020-01-01','ACTIVE')",GEO);
    }
    @AfterAll static void close(){if(context!=null)context.close();if(policyStub!=null)policyStub.stop(0);}
    Map<String,Object> input(String name){return new HashMap<>(Map.of("name_vi",name,"address","fixture address","geographic_unit_id",GEO.toString(),"lat",10.77,"lon",106.69));}
    UUID create(String name){return (UUID)places.create(input(name),USER).get("place_id");}
    @Test void placeAddressSearchNormalizesAccentsAndTracksAddressUpdates(){
        var body=input("Address search landmark");body.put("address","123 Đường Trần Phú, Đà Nẵng");
        UUID id=(UUID)places.create(body,USER).get("place_id");
        places.update(id,1,Map.of("status","PUBLISHED"),USER);
        assertThat(places.search(Map.of("q","123 duong tran phu"))).extracting(row->row.get("place_id")).contains(id);
        assertThat(places.search(Map.of("q","Đà Nẵng"))).extracting(row->row.get("place_id")).contains(id);
        places.update(id,2,Map.of("address","456 Nguyễn Huệ, Huế"),USER);
        assertThat(places.search(Map.of("q","123 duong tran phu"))).extracting(row->row.get("place_id")).doesNotContain(id);
        assertThat(places.search(Map.of("q","456 nguyen hue"))).extracting(row->row.get("place_id")).contains(id);
        places.update(id,3,Map.of("name","Renamed landmark"),USER);
        assertThat(places.search(Map.of("q","456 Nguyễn Huệ"))).extracting(row->row.get("place_id")).contains(id);
        assertThat(places.search(Map.of("q","renamed landmark"))).extracting(row->row.get("place_id")).contains(id);
    }
    @Test void frontendPlacePatchBindsGeographicUuidAndPersistsReadAfterWrite(){
        UUID id=create("Frontend place patch fixture"),updatedGeo=UUID.randomUUID();
        db.update("INSERT INTO catalog.geographic_units(geographic_unit_id,unit_type,code,name_vi,version,valid_from,status) VALUES(?,'PROVINCE',?,'Other fixture',1,'2020-01-01','ACTIVE')",updatedGeo,updatedGeo.toString());
        var body=new LinkedHashMap<String,Object>();body.put("name","Updated frontend place");body.put("latitude",10.8);body.put("longitude",106.7);body.put("geographic_unit_id",updatedGeo.toString());body.put("price",null);body.put("currency","VND");body.put("category_ids",List.of());body.put("tag_ids",List.of());body.put("amenity_ids",List.of());body.put("destination_ids",List.of());body.put("media_keys",List.of());
        var saved=places.update(id,1,body,USER);
        assertThat(saved.get("version")).isEqualTo(2L);
        var actual=places.place(id,false);
        assertThat(actual.get("name")).isEqualTo("Updated frontend place");assertThat(actual.get("geographic_unit_id")).isEqualTo(updatedGeo);
        assertThat(((Number)actual.get("latitude")).doubleValue()).isEqualTo(10.8);assertThat(((Number)actual.get("longitude")).doubleValue()).isEqualTo(106.7);assertThat(actual.get("price")).isNull();
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.place_versions WHERE place_id=?",Integer.class,id)).isEqualTo(2);
    }
    @Test void offeringPaginationRetainsRecordsBeyondFirstHundred(){
        UUID place=create("Offering cursor anchor");
        db.update("INSERT INTO catalog.offerings(offering_id,place_id,item_type,name_vi) SELECT gen_random_uuid(),?,'SERVICE','Cursor offering '||i FROM generate_series(1,101) i",place);
        var offerings=context.getBean(OfferingRepository.class);
        var rows=offerings.list(place,false);
        assertThat(rows).hasSize(101);
        var request=new org.springframework.mock.web.MockHttpServletRequest("GET","/api/v1/admin/offerings");
        request.setParameter("limit","100");
        org.springframework.web.context.request.RequestContextHolder.setRequestAttributes(new org.springframework.web.context.request.ServletRequestAttributes(request));
        try{
            var first=vn.smarttravel.catalog.shared.web.Representations.page(rows);
            assertThat((List<?>)first.get("items")).hasSize(100);
            request.setParameter("cursor",first.get("next_cursor").toString());
            var second=vn.smarttravel.catalog.shared.web.Representations.page(rows);
            assertThat((List<?>)second.get("items")).hasSize(1);
            assertThat(second.get("next_cursor")).isNull();
        }finally{org.springframework.web.context.request.RequestContextHolder.resetRequestAttributes();}
    }
    @Test void frontendOfferingPatchPersistsAnchorTypePriceAndPublication(){
        UUID first=create("First offering frontend anchor"),second=create("Second offering frontend anchor");
        places.update(first,1,Map.of("status","PUBLISHED"),USER);places.update(second,1,Map.of("status","PUBLISHED"),USER);
        var offerings=context.getBean(OfferingRepository.class);
        UUID id=(UUID)offerings.create(Map.of("place_id",first.toString(),"type","SERVICE","name","Frontend service","price",10000,"currency","VND"),USER).get("offering_id");
        offerings.update(id,1,Map.of("place_id",second.toString(),"type","ACTIVITY","name","Updated frontend activity","price",0,"currency","VND","status","PUBLISHED"));
        var actual=offerings.get(id,false);
        assertThat(actual.get("place_id")).isEqualTo(second);assertThat(actual.get("item_type")).isEqualTo("ACTIVITY");assertThat(actual.get("name_vi")).isEqualTo("Updated frontend activity");
        assertThat(((Number)actual.get("price_min")).doubleValue()).isZero();assertThat(actual.get("status")).isEqualTo("PUBLISHED");assertThat(((Number)actual.get("version")).longValue()).isEqualTo(2L);
        assertThat(offerings.list(first,true)).isEmpty();assertThat(offerings.list(second,true)).extracting(row->row.get("offering_id")).containsExactly(id);
        assertThatThrownBy(()->offerings.update(id,1,Map.of("name","Stale edit"))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThat(offerings.get(id,false).get("name_vi")).isEqualTo("Updated frontend activity");
    }
    @Test void frontendTaxonomyPatchPersistsGeographicLevelAndInactiveCreation(){
        var taxonomy=context.getBean(TaxonomyRepository.class);
        UUID id=(UUID)taxonomy.create("geographic-units",Map.of("name","Frontend geography","level","PROVINCE"),USER).get("geographic_unit_id");
        taxonomy.update("geographic-units",id,1L,Map.of("name","Updated geography","level","DISTRICT"),USER);
        var actual=taxonomy.get("geographic-units",id);
        assertThat(actual.get("name_vi")).isEqualTo("Updated geography");assertThat(actual.get("unit_type")).isEqualTo("DISTRICT");assertThat(((Number)actual.get("version")).longValue()).isEqualTo(2L);
        for(String kind:List.of("tags","amenities")){
            var created=taxonomy.create(kind,Map.of("name","Inactive "+kind,"active",false),USER);
            assertThat(created.get("active")).isEqualTo(false);
        }
    }
    @Test void mutationHistoryOutboxVisibilityAndOldRating(){
        UUID id=create("Bảo tàng fixture");assertThat(places.search(Map.of("q","bao tang"))).isEmpty();
        places.update(id,1,Map.of("status","PUBLISHED","price_min",0,"price_max",0),USER);
        assertThat(places.search(Map.of("q","bao tang","minPrice","0","maxPrice","0"))).hasSize(1);
        var rating=Map.<String,Object>of("place_id",id,"count",2,"sum",9,"version",3,"as_of","2026-10-10T00:00:00Z");UUID event=UUID.randomUUID();
        assertThat(places.rating(event,rating)).isTrue();assertThat(places.rating(event,rating)).isFalse();
        places.rating(UUID.randomUUID(),Map.of("place_id",id,"count",1,"sum",1,"version",1,"as_of","2026-10-10T00:00:00Z"));
        assertThat(places.search(Map.of("minRating","4"))).hasSize(1);
        places.update(id,2,Map.of("status","HIDDEN"),USER);assertThatThrownBy(()->places.place(id,true)).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.place_versions WHERE place_id=?",Integer.class,id)).isEqualTo(3);
        assertThat(db.queryForObject("SELECT source_version FROM catalog.place_rating_summary WHERE place_id=?",Long.class,id)).isEqualTo(3);
    }
    @Test void internalFeatureSnapshotIncludesAuditedLineageWithoutChangingPublicPlace(){
        UUID id=create("Lineage bootstrap fixture");
        db.update("UPDATE catalog.place_versions SET source_id=? WHERE place_id=? AND version_no=1",source,id);
        var feature=places.featureSnapshot().stream().filter(row->id.equals(row.get("place_id"))).findFirst().orElseThrow();
        assertThat(feature.get("source_id")).isEqualTo(source);
        assertThat(vn.smarttravel.catalog.shared.web.Representations.place(places.place(id,false))).doesNotContainKey("source_id");
    }
    @Test void concurrentVersionAllowsOneCommit()throws Exception{
        UUID id=create("Concurrency fixture");var pool=Executors.newFixedThreadPool(2);var latch=new CountDownLatch(1);
        try{var tasks=new ArrayList<Future<Boolean>>();for(int n=0;n<2;n++){final int current=n;tasks.add(pool.submit(()->{latch.await();try{places.update(id,1,Map.of("description","writer "+current),USER);return true;}catch(org.springframework.web.server.ResponseStatusException e){return false;}}));}latch.countDown();int wins=0;for(var task:tasks)if(task.get())wins++;assertThat(wins).isEqualTo(1);assertThat(places.place(id,false).get("version")).isEqualTo(2L);}finally{pool.shutdownNow();}
    }
    @Test void businessRequiresVerifiedMembershipAndConflictPreservesPlace(){
        UUID place=create("Business fixture");UUID company=(UUID)business.create(USER,Map.of("display_name","fixture business")).get("business_id");
        assertThatThrownBy(()->business.claim(company,USER,Map.of("place_id",place,"evidence_object_key","private/evidence"))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        business.verify(company,1,"VERIFIED");
        assertThatThrownBy(()->business.claim(company,OTHER,Map.of("place_id",place,"evidence_object_key","private/evidence"))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        @SuppressWarnings("unchecked") var claim=(Map<String,Object>)business.claim(company,USER,Map.of("place_id",place,"evidence_object_key","private/evidence"));UUID claimId=(UUID)claim.get("claim_id");business.reviewClaim(claimId,OTHER,1L,"APPROVED","validated");
        @SuppressWarnings("unchecked")var request=(Map<String,Object>)business.request(claimId,USER,1,Map.of("description","business edit"));places.update(place,1,Map.of("description","admin edit"),OTHER);
        @SuppressWarnings("unchecked")var result=(Map<String,Object>)business.reviewRequest((UUID)request.get("request_id"),OTHER,1L,"APPROVED","reviewed");assertThat(result.get("status")).isEqualTo("CONFLICT");assertThat(places.place(place,false).get("description")).isEqualTo("admin edit");
    }
    @Test void openingOvernight24HoursHolidayAndRejectedLongShiftRollback(){
        UUID id=create("Opening hours fixture");places.update(id,1,Map.of("opening_hours",List.of(Map.of("weekday",1,"open","22:00","close","02:00","overnight",true),Map.of("weekday",2,"open","00:00","close","00:00","overnight",true))),USER);
        assertThat((List<?>)places.place(id,false).get("opening_hours")).hasSize(2);
        assertThatThrownBy(()->places.update(id,2,Map.of("opening_hours",List.of(Map.of("weekday",3,"open","10:00","close","12:00","overnight",true))),USER)).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThat(places.place(id,false).get("version")).isEqualTo(2L);
        assertThatThrownBy(()->places.update(id,2,Map.of("opening_exceptions",List.of(Map.of("local_date","2026-10-10","is_closed",true),Map.of("local_date","2026-10-10","is_closed",false,"open_time","08:00","close_time","18:00"))),USER)).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.opening_exceptions WHERE place_id=?",Integer.class,id)).isZero();
    }
    @Test void hierarchyCycleEffectiveOverlapAndEventPublishScheduleAreRejected(){
        var taxonomy=context.getBean(TaxonomyRepository.class);UUID parent=UUID.randomUUID(),child=UUID.randomUUID();taxonomy.create("categories",Map.of("id",parent,"code",parent.toString(),"name","Parent"),USER);taxonomy.create("categories",Map.of("id",child,"parent_id",parent,"code",child.toString(),"name","Child"),USER);
        assertThatThrownBy(()->taxonomy.update("categories",parent,null,Map.of("parent_id",child),USER)).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        String code=UUID.randomUUID().toString();taxonomy.create("geographic-units",Map.of("unit_type","PROVINCE","code",code,"name","Range A","valid_from","2020-01-01","valid_to","2025-12-31"),USER);
        assertThatThrownBy(()->taxonomy.create("geographic-units",Map.of("unit_type","PROVINCE","code",code,"name","Range B","valid_from","2025-01-01","valid_to","2026-12-31","version",2),USER)).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        UUID place=create("Offering anchor");places.update(place,1,Map.of("status","PUBLISHED"),USER);var offerings=context.getBean(OfferingRepository.class);UUID event=(UUID)offerings.create(Map.of("place_id",place,"item_type","EVENT","name","Timed free fixture","price",0),USER).get("offering_id");
        assertThatThrownBy(()->offerings.update(event,1,Map.of("status","PUBLISHED"))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        offerings.update(event,1,Map.of("source_url","https://example.invalid/timed-event","schedules",List.of(Map.of("starts_at","2026-10-11T01:00:00Z","ends_at","2026-10-11T02:00:00Z"))));offerings.update(event,2,Map.of("status","PUBLISHED"));assertThat(offerings.list(place,true)).hasSize(1);
    }
    @Test void offeringPublicationPreservesDraftEditsAndRejectsHiddenAnchors(){
        UUID place=create("Non-AI offering publication");
        var offerings=context.getBean(OfferingRepository.class);
        UUID offering=(UUID)offerings.create(Map.of("place_id",place,"type","ACTIVITY","name","Guided walk","price",10000),USER).get("offering_id");
        assertThat(offerings.list(place,true)).isEmpty();
        assertThatThrownBy(()->offerings.update(offering,1,Map.of("status","PUBLISHED")))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThat(offerings.get(offering,false).get("version")).isEqualTo(1L);
        places.update(place,1,Map.of("status","PUBLISHED"),USER);
        offerings.update(offering,1,Map.of("price",12000)); // Existing clients omit status.
        assertThat(offerings.list(place,true)).isEmpty();
        offerings.update(offering,2,Map.of("status","PUBLISHED"));
        assertThat(offerings.list(place,true)).extracting(row->row.get("offering_id")).containsExactly(offering);
        places.update(place,2,Map.of("status","HIDDEN"),USER);
        assertThat(offerings.list(place,true)).isEmpty();
        assertThatThrownBy(()->offerings.update(offering,3,Map.of("status","PUBLISHED")))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThat(offerings.get(offering,false).get("version")).isEqualTo(3L);
    }
    @Test void idempotencyReplayReturnsOriginalAndPayloadConflictDoesNotMutate(){
        var idempotency=context.getBean(IdempotencyRepository.class);var body=input("Idempotent fixture");String key=UUID.randomUUID().toString();
        @SuppressWarnings("unchecked")var first=(Map<String,Object>)idempotency.execute(USER.toString(),"create",key,body,()->places.create(body,USER));
        @SuppressWarnings("unchecked")var duplicate=(Map<String,Object>)idempotency.execute(USER.toString(),"create",key,body,()->places.create(body,USER));assertThat(duplicate.get("place_id").toString()).isEqualTo(first.get("place_id").toString());
        assertThatThrownBy(()->idempotency.execute(USER.toString(),"create",key,input("Different payload"),()->places.create(input("Different payload"),USER))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.places WHERE name_vi='Idempotent fixture'",Integer.class)).isEqualTo(1);
    }
    com.fasterxml.jackson.databind.JsonNode command(UUID event,UUID command,UUID place,long expected,Map<String,Object> fields){return context.getBean(ObjectMapper.class).valueToTree(Map.of("event_id",event,"event_type","ingestion.place.upsert-requested.v1","schema_version",1,"producer","ingestion","payload",Map.of("command_id",command,"source_id",source,"source_version",1,"proposed_place_id",place,"expected_catalog_version",expected,"normalized",fields)));}
    @Test void importCommandDuplicateProtectedFieldsAndSourceRevocationFailClosed(){
        var events=context.getBean(vn.smarttravel.catalog.infrastructure.events.repository.EventRepository.class);UUID place=create("Protected admin name"),command=UUID.randomUUID();var event=command(UUID.randomUUID(),command,place,1,Map.of("name","Imported lower priority name"));assertThat(events.accept(event)).isTrue();assertThat(places.place(place,false).get("name")).isEqualTo("Protected admin name");assertThat(events.accept(event)).isFalse();events.accept(command(UUID.randomUUID(),command,place,1,Map.of("name","Imported lower priority name")));assertThat(db.queryForObject("SELECT count(*) FROM catalog.outbox_events WHERE event_type='catalog.place-import.rejected.v1' AND payload->'payload'->>'error_code'='PROTECTED_FIELD_CONFLICT' AND aggregate_id=?",Integer.class,command.toString())).isEqualTo(1);
        var revoke=context.getBean(ObjectMapper.class).valueToTree(Map.of("event_id",UUID.randomUUID(),"event_type","ingestion.source-policy.changed.v1","schema_version",1,"producer","ingestion","payload",Map.of("source_id",source,"source_version",2,"status","REVOKED","allow_storage",false)));events.accept(revoke);UUID denied=UUID.randomUUID();events.accept(command(UUID.randomUUID(),denied,place,1,Map.of("name","Denied")));assertThat(db.queryForObject("SELECT count(*) FROM catalog.outbox_events WHERE event_type='catalog.place-import.rejected.v1' AND aggregate_id=?",Integer.class,denied.toString())).isEqualTo(1);assertThat(places.place(place,false).get("version")).isEqualTo(1L);
    }
    @Test void dependencyFailureRollsBackCommandInboxAndResult(){var events=context.getBean(vn.smarttravel.catalog.infrastructure.events.repository.EventRepository.class);UUID place=create("Retry command fixture"),event=UUID.randomUUID();policyDown=true;try{assertThatThrownBy(()->events.accept(command(event,UUID.randomUUID(),place,1,Map.of("name","Retry")))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);assertThat(db.queryForObject("SELECT count(*) FROM catalog.inbox_events WHERE event_id=?",Integer.class,event)).isZero();assertThat(places.place(place,false).get("version")).isEqualTo(1L);}finally{policyDown=false;}}
    @Test void unknownPriceFreePriceDistanceAndAliasesAreDistinct(){UUID free=create("Free distance fixture"),unknown=create("Unknown price fixture");places.update(free,1,Map.of("status","PUBLISHED","price_min",0,"price_max",0),USER);places.update(unknown,1,Map.of("status","PUBLISHED"),USER);assertThat(places.place(unknown,true).get("price")).isNull();assertThat(places.search(Map.of("q","free distance","maxPrice","0","currency","VND","radiusM","1000","lat","10.77","lon","106.69"))).hasSize(1);assertThat(places.search(Map.of("q","unknown price","maxPrice","0"))).isEmpty();db.update("INSERT INTO catalog.place_aliases(alias_id,place_id,alias,normalized_alias) VALUES(?,?,?,?)",UUID.randomUUID(),free,"Former fixture",CatalogRepository.normalize("Former fixture"));assertThat(places.search(Map.of("q","former fixture"))).hasSize(1);assertThatThrownBy(()->places.search(Map.of("radiusM","1000000","lat","10.77","lon","106.69"))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);}
    @Test void cursorRejectsTamperingAndChangedFiltersAndPagesWithoutDuplicates(){
        for(int i=0;i<3;i++){UUID id=create("Cursor isolated fixture "+i);places.update(id,1,Map.of("status","PUBLISHED"),USER);}
        var cursors=new vn.smarttravel.catalog.places.service.SearchCursor("fixture-cursor-key-32-characters-long");
        var query=Map.of("q","cursor isolated fixture","limit","2");var first=places.search(query);assertThat(first).hasSize(3);
        UUID last=(UUID)first.get(1).get("place_id");String token=cursors.encode(last,query);assertThat(cursors.decode(token,query)).isEqualTo(last);
        assertThatThrownBy(()->cursors.decode(token+"tampered",query)).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThatThrownBy(()->cursors.decode(token,Map.of("q","other","limit","2"))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        var next=new HashMap<>(query);next.put("afterId",last.toString());assertThat(places.search(next)).hasSize(1).allSatisfy(row->assertThat(row.get("place_id")).isNotIn(first.get(0).get("place_id"),last));
    }
    @Test void privateEvidenceRemainsPrivateAfterApprovalAndSpatialExplainUsesIndex(){
        var media=new vn.smarttravel.catalog.media.repository.MediaRepository(db);UUID id=UUID.randomUUID();media.create(id,"private/"+USER+"/fixture","fixture-sha","image/png",8,USER);media.review(id,OTHER,"APPROVED","checked");assertThatThrownBy(()->media.get(id,true)).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        var template=new org.springframework.transaction.support.TransactionTemplate(context.getBean(DataSourceTransactionManager.class));
        String explain=template.execute(status->{db.execute("SET LOCAL enable_seqscan=off");return String.join("\n",db.queryForList("EXPLAIN SELECT place_id FROM catalog.places WHERE ST_DWithin(location,ST_SetSRID(ST_MakePoint(106.69,10.77),4326)::geography,1000)",String.class));});
        assertThat(explain).containsIgnoringCase("index");System.out.println("Catalog spatial EXPLAIN: "+explain);
    }
    @Test void deletionWaitsForBusinessMutationThenScrubsItBeforeAcknowledging()throws Exception{
        UUID user=UUID.randomUUID();var tx=new org.springframework.transaction.support.TransactionTemplate(context.getBean(DataSourceTransactionManager.class));
        var created=new CountDownLatch(1);var release=new CountDownLatch(1);var pool=Executors.newFixedThreadPool(2);
        var event=context.getBean(ObjectMapper.class).valueToTree(Map.of("event_id",UUID.randomUUID(),"event_type","identity.user.deletion-requested.v1","schema_version",1,"producer","identity","payload",Map.of("user_id",user,"deletion_request_id",UUID.randomUUID())));
        try{
            var creating=pool.submit(()->tx.execute(status->{var row=business.create(user,Map.of("display_name","Deletion race","contact_email","pii@synthetic.invalid"));created.countDown();try{if(!release.await(10,TimeUnit.SECONDS))throw new IllegalStateException("Fence timeout");}catch(InterruptedException error){Thread.currentThread().interrupt();throw new IllegalStateException(error);}return row;}));
            assertThat(created.await(10,TimeUnit.SECONDS)).isTrue();
            var deleting=pool.submit(()->context.getBean(vn.smarttravel.catalog.infrastructure.events.repository.EventRepository.class).accept(event));
            assertThatThrownBy(()->deleting.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);release.countDown();UUID businessId=(UUID)creating.get(10,TimeUnit.SECONDS).get("business_id");assertThat(deleting.get(10,TimeUnit.SECONDS)).isTrue();
            assertThat(business.business(businessId).get("contact_email")).isNull();assertThat(db.queryForObject("SELECT count(*) FROM catalog.business_members WHERE user_id=?",Integer.class,user)).isZero();
            assertThatThrownBy(()->business.create(user,Map.of("display_name","After deletion"))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        }finally{release.countDown();pool.shutdownNow();}
    }
    @Test void suspendedAdminCannotReviewOrMutateActorlessAdministrativeCommands(){
        UUID admin=UUID.randomUUID();db.update("INSERT INTO catalog.user_status_projections(user_id,status,source_version) VALUES(?,'SUSPENDED',1)",admin);
        assertThatThrownBy(()->business.verificationReview(UUID.randomUUID(),admin,1L,"APPROVE","checked")).isInstanceOf(org.springframework.web.server.ResponseStatusException.class).satisfies(error->assertThat(((org.springframework.web.server.ResponseStatusException)error).getStatusCode().value()).isEqualTo(403));
        assertThatThrownBy(()->business.reviewRequest(UUID.randomUUID(),admin,1L,"APPROVED","checked")).isInstanceOf(org.springframework.web.server.ResponseStatusException.class).satisfies(error->assertThat(((org.springframework.web.server.ResponseStatusException)error).getStatusCode().value()).isEqualTo(403));
        var jwt=org.springframework.security.oauth2.jwt.Jwt.withTokenValue("fixture").header("alg","RS256").subject(admin.toString()).build();
        var security=org.springframework.security.core.context.SecurityContextHolder.createEmptyContext();security.setAuthentication(new org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken(jwt));org.springframework.security.core.context.SecurityContextHolder.setContext(security);
        try{
            assertThatThrownBy(()->business.verify(UUID.randomUUID(),1,"VERIFIED")).isInstanceOf(org.springframework.web.server.ResponseStatusException.class).satisfies(error->assertThat(((org.springframework.web.server.ResponseStatusException)error).getStatusCode().value()).isEqualTo(403));
            assertThatThrownBy(()->context.getBean(OfferingRepository.class).update(UUID.randomUUID(),1,Map.of("name","forged"))).isInstanceOf(org.springframework.web.server.ResponseStatusException.class).satisfies(error->assertThat(((org.springframework.web.server.ResponseStatusException)error).getStatusCode().value()).isEqualTo(403));
        }finally{org.springframework.security.core.context.SecurityContextHolder.clearContext();}
    }
    @Test void batchHydratedSearchAndTaxonomyListMatchSinglePlaceAndTaxonomyGet(){
        var taxonomy=context.getBean(TaxonomyRepository.class);
        UUID category=(UUID)taxonomy.create("categories",Map.of("name","Batch category fixture"),USER).get("category_id");
        UUID tag=(UUID)taxonomy.create("tags",Map.of("name","Batch tag fixture"),USER).get("tag_id");
        UUID amenity=(UUID)taxonomy.create("amenities",Map.of("name","Batch amenity fixture"),USER).get("amenity_id");
        UUID unit=(UUID)taxonomy.create("geographic-units",Map.of("name","Batch unit fixture","level","DISTRICT","parent_id",GEO.toString(),"aliases",List.of("Batch alias")),USER).get("geographic_unit_id");
        UUID dest=(UUID)taxonomy.create("destinations",Map.of("name","Batch dest fixture","geographic_unit_ids",List.of(unit.toString())),USER).get("destination_id");
        var media=new vn.smarttravel.catalog.media.repository.MediaRepository(db);
        UUID publicMedia=UUID.randomUUID(), privateMedia=UUID.randomUUID();
        media.create(publicMedia,"places/batch/photo.png","sha-public","image/png",16,USER);media.review(publicMedia,OTHER,"APPROVED","ok");
        media.create(privateMedia,"private/"+USER+"/secret.png","sha-priv","image/png",16,USER);media.review(privateMedia,OTHER,"APPROVED","ok");
        var richInput=input("Batch rich place fixture");
        richInput.put("geographic_unit_id",unit.toString());richInput.put("name_en","Batch rich EN");richInput.put("description","Rich description");
        richInput.put("price_min",15000);richInput.put("price_max",30000);
        richInput.put("category_ids",List.of(category.toString()));richInput.put("tag_ids",List.of(tag.toString()));richInput.put("amenity_ids",List.of(amenity.toString()));
        richInput.put("opening_hours",List.of(Map.of("weekday",1,"open","08:00","close","17:30","overnight",false)));
        richInput.put("media_keys",List.of("places/batch/photo.png"));
        UUID rich=(UUID)places.create(richInput,USER).get("place_id");
        places.update(rich,1,Map.of("status","PUBLISHED"),USER);
        UUID plain=create("Batch plain place fixture");
        places.update(plain,1,Map.of("status","PUBLISHED"),USER);
        var found=places.search(Map.of("q","Batch","limit","20"));
        var byId=new HashMap<UUID,Map<String,Object>>();
        for(var row:found) byId.put((UUID)row.get("place_id"),vn.smarttravel.catalog.shared.web.Representations.place(row));
        assertThat(byId.get(rich)).isEqualTo(vn.smarttravel.catalog.shared.web.Representations.place(places.place(rich,true)));
        assertThat(byId.get(plain)).isEqualTo(vn.smarttravel.catalog.shared.web.Representations.place(places.place(plain,true)));
        assertThat(byId.get(rich).get("destination_ids")).asInstanceOf(org.assertj.core.api.InstanceOfAssertFactories.LIST).containsExactly(dest);
        assertThat(byId.get(rich).get("media_keys")).asInstanceOf(org.assertj.core.api.InstanceOfAssertFactories.LIST).containsExactly("places/batch/photo.png");
        var destRow=taxonomy.list("destinations").stream().filter(r->dest.equals(r.get("destination_id"))).findFirst().orElseThrow();
        assertThat(destRow.get("geographic_unit_ids")).isEqualTo(taxonomy.get("destinations",dest).get("geographic_unit_ids"));
        var unitRow=taxonomy.list("geographic-units").stream().filter(r->unit.equals(r.get("geographic_unit_id"))).findFirst().orElseThrow();
        assertThat(unitRow.get("aliases")).isEqualTo(taxonomy.get("geographic-units",unit).get("aliases"));
    }
    @Test void claimReviewEnforcesStateTransitionsIfMatchAndConcurrency() throws Exception {
        UUID place1 = create("Claim transition place 1");
        UUID place2 = create("Claim transition place 2");
        UUID place3 = create("Claim concurrent place");
        UUID company = (UUID) business.create(USER, Map.of("display_name", "Transition Biz")).get("business_id");
        business.verify(company, 1L, "VERIFIED");

        @SuppressWarnings("unchecked") var rejectedClaim = (Map<String, Object>) business.claim(company, USER, Map.of("place_id", place1, "evidence_object_key", "private/ev1"));
        UUID rejectedId = (UUID) rejectedClaim.get("claim_id");
        // Wrong If-Match -> 409; PENDING -> REVOKED -> 409
        assertThatThrownBy(() -> business.reviewClaim(rejectedId, OTHER, 99L, "REJECTED", "wrong version"))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .satisfies(e -> assertThat(((org.springframework.web.server.ResponseStatusException) e).getStatusCode().value()).isEqualTo(409));
        assertThatThrownBy(() -> business.reviewClaim(rejectedId, OTHER, 1L, "REVOKED", "cannot revoke pending"))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .satisfies(e -> assertThat(((org.springframework.web.server.ResponseStatusException) e).getStatusCode().value()).isEqualTo(409));
        business.reviewClaim(rejectedId, OTHER, 1L, "REJECTED", "insufficient proof");
        // REJECTED -> APPROVED -> 409
        assertThatThrownBy(() -> business.reviewClaim(rejectedId, OTHER, 2L, "APPROVED", "re-approve denied"))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .satisfies(e -> assertThat(((org.springframework.web.server.ResponseStatusException) e).getStatusCode().value()).isEqualTo(409));

        @SuppressWarnings("unchecked") var approvedClaim = (Map<String, Object>) business.claim(company, USER, Map.of("place_id", place2, "evidence_object_key", "private/ev2"));
        UUID approvedId = (UUID) approvedClaim.get("claim_id");
        @SuppressWarnings("unchecked") var appRes = (Map<String, Object>) business.reviewClaim(approvedId, OTHER, 1L, "APPROVED", "ok");
        assertThat(appRes.get("version")).isEqualTo(2L);
        @SuppressWarnings("unchecked") var revRes = (Map<String, Object>) business.reviewClaim(approvedId, OTHER, 2L, "REVOKED", "owner changed");
        assertThat(revRes.get("version")).isEqualTo(3L);
        // REVOKED -> APPROVED -> 409
        assertThatThrownBy(() -> business.reviewClaim(approvedId, OTHER, 3L, "APPROVED", "re-approve revoked"))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .satisfies(e -> assertThat(((org.springframework.web.server.ResponseStatusException) e).getStatusCode().value()).isEqualTo(409));

        // Concurrent review of a PENDING claim -> 1 succeeds, 1 gets 409
        @SuppressWarnings("unchecked") var raceClaim = (Map<String, Object>) business.claim(company, USER, Map.of("place_id", place3, "evidence_object_key", "private/ev3"));
        UUID raceId = (UUID) raceClaim.get("claim_id");
        var pool = Executors.newFixedThreadPool(2);
        var latch = new CountDownLatch(1);
        try {
            var f1 = pool.submit(() -> { latch.await(); try { business.reviewClaim(raceId, OTHER, 1L, "APPROVED", "win1"); return 200; } catch (org.springframework.web.server.ResponseStatusException e) { return e.getStatusCode().value(); } });
            var f2 = pool.submit(() -> { latch.await(); try { business.reviewClaim(raceId, OTHER, 1L, "REJECTED", "win2"); return 200; } catch (org.springframework.web.server.ResponseStatusException e) { return e.getStatusCode().value(); } });
            latch.countDown();
            assertThat(List.of(f1.get(10, TimeUnit.SECONDS), f2.get(10, TimeUnit.SECONDS))).containsExactlyInAnyOrder(200, 409);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test void placeMediaSubmissionAttachesAndThreeWayConflictRebasesNonOverlappingChanges(){
        UUID place=create("Three-way fixture");
        UUID company=(UUID)business.create(USER,Map.of("display_name","Rebase business")).get("business_id");
        business.verify(company,1,"VERIFIED");
        @SuppressWarnings("unchecked") var claim=(Map<String,Object>)business.claim(company,USER,Map.of("place_id",place,"evidence_object_key","private/proof"));
        UUID claimId=(UUID)claim.get("claim_id");
        business.reviewClaim(claimId,OTHER,1L,"APPROVED","ok");

        // Pending change_request on description at expected_version=1
        @SuppressWarnings("unchecked") var descReq=(Map<String,Object>)business.request(claimId,USER,1,Map.of("description","Updated description after photo"));
        // Pending change_request on name_en at expected_version=1 (will overlap with an admin edit on name_en)
        @SuppressWarnings("unchecked") var nameEnReq=(Map<String,Object>)business.request(claimId,USER,1,Map.of("name_en","Stale business EN"));

        // Submit and approve a place photo via MediaRepository (bumps version 1 -> 2 and records place_versions snapshot).
        var mediaRepo=new vn.smarttravel.catalog.media.repository.MediaRepository(db);
        UUID photoId=UUID.randomUUID();
        mediaRepo.create(photoId,"quarantine/"+USER+"/"+photoId,"sha-photo","image/png",70,USER,"IMAGE_REENCODE_V1",java.time.Instant.now());
        mediaRepo.attachPlaceSubmission(photoId,place,USER);
        mediaRepo.approveAndAttach(photoId,OTHER,"clean photo",places);
        assertThat(places.place(place,false).get("version")).isEqualTo(2L);
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.place_versions WHERE place_id=? AND version_no=2",Integer.class,place)).isEqualTo(1);

        // Non-overlapping change_request on description MUST rebase and succeed (version 2 -> 3) while keeping the photo.
        @SuppressWarnings("unchecked") var descResult=(Map<String,Object>)business.reviewRequest((UUID)descReq.get("request_id"),OTHER,1L,"APPROVED","rebase ok");
        assertThat(descResult.get("status")).isEqualTo("APPROVED");
        var afterDesc=places.place(place,false);
        assertThat(afterDesc.get("version")).isEqualTo(3L);
        assertThat(afterDesc.get("description")).isEqualTo("Updated description after photo");
        assertThat((List<?>)afterDesc.get("media_keys")).hasSize(1);

        // Overlapping media_keys rebase MUST throw 409 because photo approval altered media_keys.
        assertThatThrownBy(()->places.resolveRebaseableVersion(place,1,Map.of("media_keys",List.of())))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .satisfies(ex->assertThat(((org.springframework.web.server.ResponseStatusException)ex).getStatusCode().value()).isEqualTo(409));

        // Overlapping change_request on name_en after admin edits name_en MUST return CONFLICT (version 3 -> 4).
        places.update(place,3,Map.of("name_en","Admin EN"),OTHER);
        @SuppressWarnings("unchecked") var nameEnResult=(Map<String,Object>)business.reviewRequest((UUID)nameEnReq.get("request_id"),OTHER,1L,"APPROVED","check conflict");
        assertThat(nameEnResult.get("status")).isEqualTo("CONFLICT");

        // Archived place must also reject stale expected_version rebase (version 4 -> 5).
        places.update(place,4,Map.of("status","ARCHIVED"),OTHER);
        assertThatThrownBy(()->places.resolveRebaseableVersion(place,1,Map.of("opening_hours",List.of())))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .satisfies(ex->assertThat(((org.springframework.web.server.ResponseStatusException)ex).getStatusCode().value()).isEqualTo(409));
    }

    @Test void v12SeedsCanonicalCategoryCodesAndPersistsPlaceNameEnPriceMaxPriceUnit() {
        var expectedCodes = List.of(
                "attraction", "museum", "scenic",
                "restaurant", "cafe", "cuisine",
                "hotel", "homestay", "guesthouse", "hostel", "motel", "apartment"
        );
        var actualCodes = db.queryForList(
                "SELECT code FROM catalog.categories WHERE active = true AND code = ANY(?)",
                String.class,
                (Object) expectedCodes.toArray(String[]::new)
        );
        assertThat(actualCodes).containsExactlyInAnyOrderElementsOf(expectedCodes);

        // Public taxonomy representation exposes code on categories (including homestay, closing F-03).
        var taxonomy = context.getBean(TaxonomyRepository.class);
        var catViews = taxonomy.list("categories").stream()
                .map(row -> vn.smarttravel.catalog.shared.web.Representations.taxonomy("categories", row))
                .toList();
        assertThat(catViews).anySatisfy(row -> {
            assertThat(row.get("code")).isEqualTo("homestay");
            assertThat(row.get("name")).isEqualTo("Homestay");
        });

        // Explicit code on category create is preserved; blank code falls back to UUID.
        String customCode = "custom_" + UUID.randomUUID().toString().substring(0, 8);
        var customCat = taxonomy.create("categories", Map.of("name", "Custom Code Cat", "code", " " + customCode + " "), USER);
        assertThat(customCat.get("code")).isEqualTo(customCode);
        var blankCodeCat = taxonomy.create("categories", Map.of("name", "Blank Code Cat", "code", "   "), USER);
        assertThat(blankCodeCat.get("code").toString()).matches("[0-9a-f-]{36}");

        // POST/PATCH persist name_en, price_max, price_unit; invalid price_unit is rejected.
        var body = input("V12 place metadata fixture");
        body.put("name_en", "V12 Metadata Fixture");
        body.put("price", 150000);
        body.put("price_max", 300000);
        body.put("price_unit", "PER_NIGHT");
        var created = places.create(body, USER);
        UUID id = (UUID) created.get("place_id");
        assertThat(created.get("name_en")).isEqualTo("V12 Metadata Fixture");
        assertThat(((Number) created.get("price_min")).intValue()).isEqualTo(150000);
        assertThat(((Number) created.get("price_max")).intValue()).isEqualTo(300000);
        assertThat(created.get("price_unit")).isEqualTo("PER_NIGHT");
        var represented = vn.smarttravel.catalog.shared.web.Representations.place(created);
        assertThat(represented.get("price_unit")).isEqualTo("PER_NIGHT");
        assertThat(places.place(id, false).get("price_unit")).isEqualTo("PER_NIGHT");

        var patched = places.update(id, 1, Map.of("price_unit", "PER_PERSON", "price_max", 450000), USER);
        assertThat(patched.get("price_unit")).isEqualTo("PER_PERSON");
        assertThat(((Number) patched.get("price_max")).intValue()).isEqualTo(450000);
        places.update(id, 2, Map.of("status", "PUBLISHED"), USER);
        var publicRead = vn.smarttravel.catalog.shared.web.Representations.place(places.place(id, true));
        assertThat(publicRead.get("price_unit")).isEqualTo("PER_PERSON");

        assertThatThrownBy(() -> places.update(id, 3, Map.of("price_unit", "PER_HOUR"), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .satisfies(ex -> assertThat(((org.springframework.web.server.ResponseStatusException) ex).getStatusCode().value()).isEqualTo(400));

        assertThatThrownBy(() -> db.update("UPDATE catalog.places SET price_unit='PER_HOUR' WHERE place_id=?", id))
                .isInstanceOf(org.springframework.dao.DataAccessException.class);
        assertThat(places.place(id, true).get("price_unit")).isEqualTo("PER_PERSON");

        var badCreate = input("V12 invalid unit");
        badCreate.put("price_unit", "INVALID");
        assertThatThrownBy(() -> places.create(badCreate, USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.places WHERE name_vi='V12 invalid unit'", Integer.class)).isZero();

        // Public GET /api/v1/categories representation exposes code (including homestay, closing F-03).
        var publicCategories = new vn.smarttravel.catalog.places.controller.CatalogController(
                new vn.smarttravel.catalog.places.service.CatalogService(places, null, taxonomy),
                null
        );
        var categoriesReq = new org.springframework.mock.web.MockHttpServletRequest("GET", "/api/v1/categories");
        @SuppressWarnings("unchecked")
        var apiCategories = (Map<String, Object>) publicCategories.taxonomy(categoriesReq);
        @SuppressWarnings("unchecked")
        var apiItems = (List<Map<String, Object>>) apiCategories.get("items");
        assertThat(apiItems).anySatisfy(row -> {
            assertThat(row.get("code")).isEqualTo("homestay");
            assertThat(row.get("name")).isEqualTo("Homestay");
        });
    }

    private String loadV12GuardBlock() throws Exception {
        String migrationSql = java.nio.file.Files.readString(
                java.nio.file.Path.of("src/main/resources/db/migration/V12__category_codes_and_price_unit.sql")
        );
        int start = migrationSql.indexOf("DO $$");
        int end = migrationSql.indexOf("END $$;", start) + "END $$;".length();
        assertThat(start).isGreaterThanOrEqualTo(0);
        return migrationSql.substring(start, end);
    }

    @Test void v12CategoryCollisionGuardCoversAllThreeCasesAndRollsBackCleanly() throws Exception {
        String guardBlock = loadV12GuardBlock();
        var tx = new org.springframework.transaction.support.TransactionTemplate(context.getBean(DataSourceTransactionManager.class));

        // Case 1: canonical code already held by an unrelated category.
        UUID unrelatedId = UUID.randomUUID();
        assertThatThrownBy(() -> tx.executeWithoutResult(status -> {
            db.update("UPDATE catalog.categories SET code=? WHERE code='homestay'", "tmp-orig-" + unrelatedId.toString().substring(0, 8));
            db.update("INSERT INTO catalog.categories(category_id, parent_id, code, name_vi, name_en, active) VALUES(?, NULL, 'homestay', 'Loại không liên quan', 'Unrelated', true)",
                    unrelatedId);
            db.execute(guardBlock);
        })).isInstanceOf(org.springframework.dao.DataAccessException.class)
                .hasMessageContaining("already held by unrelated category");
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.categories WHERE category_id=?", Integer.class, unrelatedId)).isZero();
        assertThat(db.queryForObject("SELECT name_vi FROM catalog.categories WHERE code='homestay'", String.class)).isEqualTo("Homestay");

        // Case 2: match_count > 1 (multiple non-canonical rows match the same target code).
        UUID dupA = UUID.randomUUID(), dupB = UUID.randomUUID();
        assertThatThrownBy(() -> tx.executeWithoutResult(status -> {
            db.update("UPDATE catalog.categories SET code=? WHERE code='homestay'", "tmp-multi-" + dupA.toString().substring(0, 8));
            db.update("INSERT INTO catalog.categories(category_id, parent_id, code, name_vi, name_en, active) VALUES(?, NULL, ?, 'Homestay', 'Homestay', true)",
                    dupB, "tmp-multi-2-" + dupB.toString().substring(0, 8));
            db.execute(guardBlock);
        })).isInstanceOf(org.springframework.dao.DataAccessException.class)
                .hasMessageContaining("2 rows match target code");
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.categories WHERE category_id=?", Integer.class, dupB)).isZero();
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.categories WHERE code='homestay'", Integer.class)).isEqualTo(1);

        // Case 3: duplicate row alongside an existing canonical code.
        UUID dupId = UUID.randomUUID();
        assertThatThrownBy(() -> tx.executeWithoutResult(status -> {
            db.update("INSERT INTO catalog.categories(category_id, parent_id, code, name_vi, name_en, active) VALUES(?, NULL, ?, 'Homestay', 'Homestay', true)",
                    dupId, "dup-homestay-" + dupId.toString().substring(0, 8));
            db.execute(guardBlock);
        })).isInstanceOf(org.springframework.dao.DataAccessException.class)
                .hasMessageContaining("duplicates existing canonical code");
        assertThat(db.queryForObject("SELECT count(*) FROM catalog.categories WHERE category_id=?", Integer.class, dupId)).isZero();
    }

    @Test void v12BackfillsUuidCodedCategoryAndReactivatesInactiveCanonicalRow() throws Exception {
        String guardBlock = loadV12GuardBlock();
        var tx = new org.springframework.transaction.support.TransactionTemplate(context.getBean(DataSourceTransactionManager.class));

        // Backfill UUID-coded 'Danh lam thắng cảnh' -> 'scenic' (plus name_en & active=true).
        tx.executeWithoutResult(status -> {
            String legacyUuidCode = UUID.randomUUID().toString();
            UUID scenicId = db.queryForObject("SELECT category_id FROM catalog.categories WHERE code='scenic'", UUID.class);
            db.update("UPDATE catalog.categories SET code=?, name_en=NULL, active=false WHERE category_id=?", legacyUuidCode, scenicId);

            // Existing canonical 'homestay' row marked inactive must be reactivated.
            UUID homestayId = db.queryForObject("SELECT category_id FROM catalog.categories WHERE code='homestay'", UUID.class);
            db.update("UPDATE catalog.categories SET active=false WHERE category_id=?", homestayId);

            db.execute(guardBlock);

            var scenicRow = db.queryForMap("SELECT code, name_en, active FROM catalog.categories WHERE category_id=?", scenicId);
            assertThat(scenicRow.get("code")).isEqualTo("scenic");
            assertThat(scenicRow.get("name_en")).isEqualTo("Scenic spot");
            assertThat(scenicRow.get("active")).isEqualTo(true);

            var homestayRow = db.queryForMap("SELECT code, active FROM catalog.categories WHERE category_id=?", homestayId);
            assertThat(homestayRow.get("code")).isEqualTo("homestay");
            assertThat(homestayRow.get("active")).isEqualTo(true);

            status.setRollbackOnly();
        });
    }

    @Test void v12IsolatedFullMigrationCoversMissingInsertIdempotentRerunAndFullRollback() throws Exception {
        String migrationSql = java.nio.file.Files.readString(
                java.nio.file.Path.of("src/main/resources/db/migration/V12__category_codes_and_price_unit.sql")
        );
        String guardBlock = loadV12GuardBlock();
        var migrationDs = new DriverManagerDataSource(
                System.getenv("DB_URL"),
                System.getenv("DB_MIGRATION_USER"),
                System.getenv("DB_MIGRATION_PASSWORD")
        );
        var migDb = new JdbcTemplate(migrationDs);
        var tx = new org.springframework.transaction.support.TransactionTemplate(new DataSourceTransactionManager(migrationDs));
        String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        String schemaOk = "v12_ok_" + suffix;
        String schemaRollbackD = "v12_rbd_" + suffix;
        String schemaRollbackE = "v12_rbe_" + suffix;
        try {
            for (String schema : List.of(schemaOk, schemaRollbackD, schemaRollbackE)) {
                migDb.execute("CREATE SCHEMA " + schema);
                migDb.execute("CREATE TABLE " + schema + ".categories (category_id uuid PRIMARY KEY, parent_id uuid, code text UNIQUE NOT NULL, name_vi text NOT NULL, name_en text, active boolean NOT NULL DEFAULT true)");
                migDb.execute("CREATE TABLE " + schema + ".places (place_id uuid PRIMARY KEY, name_vi text NOT NULL)");
            }

            // (a) Missing rows -> INSERT with seed category_id, code, name_vi, name_en, active=true + price_unit column
            String okSql = migrationSql.replace("catalog.", schemaOk + ".");
            String okGuard = guardBlock.replace("catalog.", schemaOk + ".");
            migDb.execute(okSql);
            assertThat(migDb.queryForObject("SELECT count(*) FROM " + schemaOk + ".categories", Integer.class)).isEqualTo(12);
            var homestay = migDb.queryForMap("SELECT category_id, code, name_vi, name_en, active FROM " + schemaOk + ".categories WHERE code='homestay'");
            assertThat(homestay.get("category_id")).isEqualTo(UUID.fromString("20000000-0000-0000-0000-000000000008"));
            assertThat(homestay.get("name_vi")).isEqualTo("Homestay");
            assertThat(homestay.get("name_en")).isEqualTo("Homestay");
            assertThat(homestay.get("active")).isEqualTo(true);
            assertThat(migDb.queryForObject("SELECT count(*) FROM information_schema.columns WHERE table_schema=? AND table_name='places' AND column_name='price_unit'", Integer.class, schemaOk)).isEqualTo(1);

            // (b) Idempotent re-run on already-valid canonical rows
            var idsBefore = migDb.queryForList("SELECT category_id::text FROM " + schemaOk + ".categories ORDER BY code", String.class);
            migDb.execute(okGuard);
            var idsAfter = migDb.queryForList("SELECT category_id::text FROM " + schemaOk + ".categories ORDER BY code", String.class);
            assertThat(idsAfter).isEqualTo(idsBefore).hasSize(12);

            // (d) Full DDL+DO migration rollback when canonical code is held by an unrelated row
            UUID unrelatedId = UUID.randomUUID();
            migDb.update("INSERT INTO " + schemaRollbackD + ".categories(category_id, parent_id, code, name_vi, name_en, active) VALUES(?, NULL, 'homestay', 'Loại khác', 'Other', true)", unrelatedId);
            String rbDSql = migrationSql.replace("catalog.", schemaRollbackD + ".");
            assertThatThrownBy(() -> tx.executeWithoutResult(status -> migDb.execute(rbDSql)))
                    .isInstanceOf(org.springframework.dao.DataAccessException.class)
                    .hasMessageContaining("already held by unrelated category");
            assertThat(migDb.queryForObject("SELECT count(*) FROM information_schema.columns WHERE table_schema=? AND table_name='places' AND column_name='price_unit'", Integer.class, schemaRollbackD)).isZero();
            assertThat(migDb.queryForObject("SELECT count(*) FROM " + schemaRollbackD + ".categories", Integer.class)).isEqualTo(1);

            // (e) Full DDL+DO migration rollback when >=2 rows match the same target code
            UUID m1 = UUID.randomUUID(), m2 = UUID.randomUUID();
            migDb.update("INSERT INTO " + schemaRollbackE + ".categories(category_id, parent_id, code, name_vi, name_en, active) VALUES(?, NULL, ?, 'Homestay', 'Homestay', true)", m1, "legacy-a-" + m1.toString().substring(0, 8));
            migDb.update("INSERT INTO " + schemaRollbackE + ".categories(category_id, parent_id, code, name_vi, name_en, active) VALUES(?, NULL, ?, 'Homestay', 'Home Stay', true)", m2, "legacy-b-" + m2.toString().substring(0, 8));
            String rbESql = migrationSql.replace("catalog.", schemaRollbackE + ".");
            assertThatThrownBy(() -> tx.executeWithoutResult(status -> migDb.execute(rbESql)))
                    .isInstanceOf(org.springframework.dao.DataAccessException.class)
                    .hasMessageContaining("2 rows match target code");
            assertThat(migDb.queryForObject("SELECT count(*) FROM information_schema.columns WHERE table_schema=? AND table_name='places' AND column_name='price_unit'", Integer.class, schemaRollbackE)).isZero();
            assertThat(migDb.queryForObject("SELECT count(*) FROM " + schemaRollbackE + ".categories", Integer.class)).isEqualTo(2);
        } finally {
            for (String schema : List.of(schemaOk, schemaRollbackD, schemaRollbackE)) {
                migDb.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
            }
        }
    }

    @Test void v13GeographicCodeStatusValidFromAndDestinationAliasesAndStatusToggle() {
        var taxonomy = context.getBean(TaxonomyRepository.class);
        var catalogService = new vn.smarttravel.catalog.places.service.CatalogService(places, null, taxonomy);

        // P2-14: Province with valid_from=2026-01-01 rejects ward starting 2025-07-01 (422); patching valid_from fixes it.
        String provCode = "P" + UUID.randomUUID().toString().substring(0, 6);
        var prov = taxonomy.create("geographic-units", Map.of(
                "name", "Tỉnh Hiệu Lực Mẫu",
                "level", "PROVINCE",
                "code", provCode,
                "valid_from", "2026-01-01"
        ), USER);
        UUID provId = (UUID) prov.get("geographic_unit_id");
        assertThat(prov.get("code")).isEqualTo(provCode);
        assertThat(prov.get("status")).isEqualTo("ACTIVE");

        assertThatThrownBy(() -> taxonomy.create("geographic-units", Map.of(
                "name", "Phường Hiệu Lực Mẫu",
                "level", "WARD",
                "parent_id", provId.toString(),
                "code", provCode + "-W1",
                "valid_from", "2025-07-01"
        ), USER)).isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .satisfies(ex -> assertThat(((org.springframework.web.server.ResponseStatusException) ex).getStatusCode().value()).isEqualTo(422));

        String updatedCode = "Q" + UUID.randomUUID().toString().substring(0, 6);
        var patchedProv = taxonomy.update("geographic-units", provId, 1L, Map.of(
                "code", updatedCode,
                "valid_from", "2025-07-01"
        ), USER);
        assertThat(patchedProv.get("code")).isEqualTo(updatedCode);
        var ward = taxonomy.create("geographic-units", Map.of(
                "name", "Phường Hiệu Lực Mẫu",
                "level", "WARD",
                "parent_id", provId.toString(),
                "code", updatedCode + "-W1",
                "valid_from", "2025-07-01"
        ), USER);
        UUID wardId = (UUID) ward.get("geographic_unit_id");
        assertThat(ward.get("unit_type")).isEqualTo("WARD");

        // P2-09: Retired geographic unit hidden from public taxonomy but returned by admin API with status=RETIRED.
        taxonomy.update("geographic-units", wardId, 1L, Map.of("status", "RETIRED"), USER);
        assertThat(taxonomy.get("geographic-units", wardId).get("status")).isEqualTo("RETIRED");
        var adminGeoView = vn.smarttravel.catalog.shared.web.Representations.taxonomy("geographic-units", taxonomy.get("geographic-units", wardId));
        assertThat(adminGeoView.get("code")).isEqualTo(updatedCode + "-W1");
        assertThat(adminGeoView.get("status")).isEqualTo("RETIRED");
        var req = new org.springframework.mock.web.MockHttpServletRequest("GET", "/api/v1/geographic-units");
        req.setParameter("limit", "100");
        org.springframework.web.context.request.RequestContextHolder.setRequestAttributes(new org.springframework.web.context.request.ServletRequestAttributes(req));
        try {
            @SuppressWarnings("unchecked")
            var pubPage = (Map<String, Object>) catalogService.publicTaxonomy("geographic-units");
            @SuppressWarnings("unchecked")
            var pubItems = (List<Map<String, Object>>) pubPage.get("items");
            assertThat(pubItems).noneSatisfy(r -> assertThat(r.get("id")).isEqualTo(wardId));
            assertThat(pubItems).anySatisfy(r -> {
                assertThat(r.get("id")).isEqualTo(provId);
                assertThat(r.get("code")).isEqualTo(updatedCode);
                assertThat(r.get("status")).isEqualTo("ACTIVE");
            });
        } finally {
            org.springframework.web.context.request.RequestContextHolder.resetRequestAttributes();
        }

        // P2-13: Destination aliases persisted and PATCH status=HIDDEN -> PUBLISHED preserves ID and emits event.
        var dest = taxonomy.create("destinations", Map.of(
                "name", "Trung tâm Quận 1 Mẫu",
                "geographic_unit_ids", List.of(provId.toString()),
                "aliases", List.of("Quận 1 mẫu", "Q1 mẫu")
        ), USER);
        UUID destId = (UUID) dest.get("destination_id");
        assertThat((List<String>) dest.get("aliases")).containsExactlyInAnyOrder("Quận 1 mẫu", "Q1 mẫu");
        var destRep = vn.smarttravel.catalog.shared.web.Representations.taxonomy("destinations", dest);
        assertThat(destRep.get("status")).isEqualTo("ACTIVE");
        assertThat((List<String>) destRep.get("aliases")).containsExactlyInAnyOrder("Quận 1 mẫu", "Q1 mẫu");

        taxonomy.update("destinations", destId, 1L, Map.of("status", "HIDDEN"), USER);
        assertThat(taxonomy.get("destinations", destId).get("status")).isEqualTo("HIDDEN");
        assertThat(vn.smarttravel.catalog.shared.web.Representations.taxonomy("destinations", taxonomy.get("destinations", destId)).get("status")).isEqualTo("INACTIVE");

        taxonomy.update("destinations", destId, 2L, Map.of("status", "PUBLISHED", "aliases", List.of("Quận 1 mới")), USER);
        var republished = taxonomy.get("destinations", destId);
        assertThat(republished.get("destination_id")).isEqualTo(destId);
        assertThat(republished.get("status")).isEqualTo("PUBLISHED");
        assertThat((List<String>) republished.get("aliases")).containsExactly("Quận 1 mới");

        assertThat(db.queryForObject(
                "SELECT count(*) FROM catalog.outbox_events WHERE event_type='catalog.destination.changed.v1' AND aggregate_id=?",
                Integer.class, destId.toString()
        )).isEqualTo(3);
    }

    private Map<String,Object> verifiedPrice(int min,int max,String url){return new HashMap<>(Map.of("price_min",min,"price_max",max,"price_unit","PER_ITEM","price_status","VERIFIED","price_source_url",url,"price_verified_at","2026-12-20T00:00:00Z"));}
    private Map<String,Object> verifiedOffering(UUID place,String name,int price,boolean primary){var body=verifiedPrice(price,price,"https://example.invalid/"+name);body.putAll(Map.of("place_id",place.toString(),"type","SERVICE","name",name,"status","PUBLISHED","currency","VND","is_primary",primary));return body;}
    private long versionOf(UUID place){return ((Number)places.place(place,false).get("version")).longValue();}
    private void assertPrice(UUID place,Integer min,Integer max,String status,String url){
        var row=places.place(place,false);
        assertThat(row.get("price_min")==null?null:((Number)row.get("price_min")).intValue()).isEqualTo(min);
        assertThat(row.get("price_max")==null?null:((Number)row.get("price_max")).intValue()).isEqualTo(max);
        assertThat(row.get("price_status")).isEqualTo(status);assertThat(row.get("price_source_url")).isEqualTo(url);
        assertThat(row).doesNotContainKey("own_pricing");
    }
    private com.fasterxml.jackson.databind.JsonNode lastPricingItems(UUID place){
        try{return new ObjectMapper().readTree(db.queryForObject("SELECT payload::text FROM catalog.outbox_events WHERE event_type='catalog.place.pricing.changed.v1' AND aggregate_id=? ORDER BY aggregate_version DESC LIMIT 1",String.class,place.toString())).path("payload").path("items");}
        catch(com.fasterxml.jackson.core.JsonProcessingException ex){throw new IllegalStateException(ex);}
    }

    @Test void removingPrimaryOfferingRestoresOwnPlacePrice(){
        var offerings=context.getBean(OfferingRepository.class);
        UUID own=create("Own price place");places.update(own,1,Map.of("status","PUBLISHED"),USER);
        places.update(own,2,verifiedPrice(50000,80000,"https://example.invalid/own"),USER);
        UUID first=(UUID)offerings.create(verifiedOffering(own,"first",150000,true),USER).get("offering_id");
        assertPrice(own,150000,150000,"VERIFIED","https://example.invalid/first");
        // Editing another offering must not disturb the representative price; switching primary keeps the own price.
        UUID second=(UUID)offerings.create(verifiedOffering(own,"second",300000,false),USER).get("offering_id");
        assertPrice(own,150000,150000,"VERIFIED","https://example.invalid/first");
        offerings.update(second,1,Map.of("is_primary",true));
        assertPrice(own,300000,300000,"VERIFIED","https://example.invalid/second");
        offerings.archive(second,2);
        assertPrice(own,50000,80000,"VERIFIED","https://example.invalid/own");
        offerings.archive(first,((Number)offerings.get(first,false).get("version")).longValue());
        assertPrice(own,50000,80000,"VERIFIED","https://example.invalid/own");
        assertThat(lastPricingItems(own)).hasSize(1);
        assertThat(lastPricingItems(own).get(0).path("price_min").asInt()).isEqualTo(50000);

        UUID none=create("No own price place");places.update(none,1,Map.of("status","PUBLISHED"),USER);
        UUID only=(UUID)offerings.create(verifiedOffering(none,"only",150000,true),USER).get("offering_id");
        offerings.archive(only,1);
        assertPrice(none,null,null,"UNKNOWN",null);
        assertThat(lastPricingItems(none)).isEmpty();
        assertThat(places.search(Map.of("q","No own price place","priceMatch","OVERLAP","minPrice","100000","maxPrice","200000"))).isEmpty();
    }

    @Test void editingPlaceWhilePrimaryOfferingIsShownOnlyChangesOwnPrice(){
        var offerings=context.getBean(OfferingRepository.class);
        UUID id=create("Edited under primary");places.update(id,1,Map.of("status","PUBLISHED"),USER);
        places.update(id,2,verifiedPrice(50000,80000,"https://example.invalid/own"),USER);
        UUID offer=(UUID)offerings.create(verifiedOffering(id,"shown",150000,true),USER).get("offering_id");
        // The admin form posts back the displayed price together with an unrelated edit.
        var form=verifiedPrice(150000,150000,"https://example.invalid/shown");form.put("name","Edited under primary 2");
        assertThat(places.update(id,versionOf(id),form,USER).get("name")).isEqualTo("Edited under primary 2");
        assertPrice(id,150000,150000,"VERIFIED","https://example.invalid/shown");
        places.update(id,versionOf(id),verifiedPrice(60000,90000,"https://example.invalid/own2"),USER);
        assertPrice(id,150000,150000,"VERIFIED","https://example.invalid/shown");
        offerings.archive(offer,1);
        assertPrice(id,60000,90000,"VERIFIED","https://example.invalid/own2");
    }

    @Test void contributedAmountNeverInheritsVerification(){
        UUID id=create("Contributed price place");places.updateAtPriority(id,1,Map.of("status","PUBLISHED"),USER,2);
        places.updateAtPriority(id,2,verifiedPrice(50000,150000,"https://example.invalid/v"),USER,2);
        places.updateAtPriority(id,3,Map.of("price",50000,"description","same amount"),USER,2);
        assertPrice(id,50000,150000,"VERIFIED","https://example.invalid/v");
        places.updateAtPriority(id,4,Map.of("price",200000),USER,2);
        assertPrice(id,200000,null,"UNKNOWN",null);
        assertThat(places.place(id,false).get("price_unit")).isNull();
        assertThat(lastPricingItems(id)).isEmpty();
        // Unverified leftovers must not block a later contribution either.
        places.updateAtPriority(id,5,Map.of("price_min",10000,"price_max",20000),USER,2);
        places.updateAtPriority(id,6,Map.of("price",30000),USER,2);
        assertPrice(id,30000,null,"UNKNOWN",null);

        // An admin verified the contributed amount: a new contribution may not silently replace it.
        places.update(id,7,Map.of("price_status","VERIFIED","price_source_url","https://example.invalid/admin","price_verified_at","2026-12-20T00:00:00Z"),USER);
        assertThatThrownBy(()->places.updateAtPriority(id,8,Map.of("price",70000),USER,2)).hasMessageContaining("PROTECTED_FIELD_CONFLICT");
        assertPrice(id,30000,null,"VERIFIED","https://example.invalid/admin");
    }

    @Test void v14PricingOverlapPrimaryNullClearValidationAndLegacyContribution() {
        var offerings = context.getBean(OfferingRepository.class);
        var nowIso = "2026-12-28T00:00:00Z";
        String uniquePrefix = "V14P" + UUID.randomUUID().toString().substring(0, 6);

        // Helper creates PUBLISHED place with pricing fields
        java.util.function.BiFunction<String, Map<String, Object>, UUID> makePlace = (label, extra) -> {
            var body = input(uniquePrefix + " " + label);
            body.putAll(extra);
            var created = places.create(body, USER);
            UUID pid = (UUID) created.get("place_id");
            places.update(pid, 1L, Map.of("status", "PUBLISHED"), USER);
            return pid;
        };

        // P3-01..P3-08 matrix for 100k..200k PER_ITEM
        UUID pOverlap = makePlace.apply("overlap", Map.of("price_min", 50000, "price_max", 150000, "price_unit", "PER_ITEM", "price_status", "VERIFIED", "price_source_url", "https://example.invalid/m1", "price_source_note", "secret-note", "price_verified_at", nowIso));
        UUID pTouch = makePlace.apply("touch", Map.of("price_min", 200000, "price_max", 300000, "price_unit", "PER_ITEM", "price_status", "VERIFIED", "price_source_url", "https://example.invalid/m2", "price_verified_at", nowIso));
        UUID pAbove = makePlace.apply("above", Map.of("price_min", 250000, "price_max", 350000, "price_unit", "PER_ITEM", "price_status", "VERIFIED", "price_source_url", "https://example.invalid/m3", "price_verified_at", nowIso));
        UUID pTicket = makePlace.apply("ticket", Map.of("price_min", 150000, "price_max", 150000, "price_unit", "PER_TICKET", "price_status", "VERIFIED", "price_source_url", "https://example.invalid/m4", "price_verified_at", nowIso));
        UUID pSplit = makePlace.apply("split", Map.of());
        offerings.create(Map.ofEntries(
                Map.entry("place_id", pSplit.toString()), Map.entry("type", "SERVICE"), Map.entry("name", "Cheap"),
                Map.entry("price_min", 50000), Map.entry("price_max", 50000), Map.entry("price_unit", "PER_ITEM"),
                Map.entry("price_status", "VERIFIED"), Map.entry("price_source_url", "https://example.invalid/s1"),
                Map.entry("price_verified_at", nowIso), Map.entry("status", "PUBLISHED"), Map.entry("currency", "VND")
        ), USER);
        offerings.create(Map.ofEntries(
                Map.entry("place_id", pSplit.toString()), Map.entry("type", "SERVICE"), Map.entry("name", "Expensive"),
                Map.entry("price_min", 250000), Map.entry("price_max", 250000), Map.entry("price_unit", "PER_ITEM"),
                Map.entry("price_status", "VERIFIED"), Map.entry("price_source_url", "https://example.invalid/s2"),
                Map.entry("price_verified_at", nowIso), Map.entry("status", "PUBLISHED"), Map.entry("currency", "VND")
        ), USER);
        // P3-06: UNKNOWN with residual number 150000
        UUID pUnknown = makePlace.apply("unknown", Map.of("price_min", 150000, "price_status", "UNKNOWN"));
        // P3-07: open upper & open lower
        UUID pOpenHigh = makePlace.apply("openhigh", Map.of("price_min", 50000, "price_unit", "PER_ITEM", "price_status", "VERIFIED", "price_source_url", "https://example.invalid/o1", "price_verified_at", nowIso));
        UUID pOpenLow = makePlace.apply("openlow", Map.of("price_max", 150000, "price_unit", "PER_ITEM", "price_status", "VERIFIED", "price_source_url", "https://example.invalid/o2", "price_verified_at", nowIso));
        // P3-08: FREE (different unit PER_TICKET)
        UUID pFree = makePlace.apply("free", Map.of("price_min", 0, "price_max", 0, "price_unit", "PER_TICKET", "price_status", "FREE", "price_source_url", "https://example.invalid/f1", "price_verified_at", nowIso));
        // P3-03: EVENT offering priced 150k PER_ITEM must NOT match place price filter
        UUID pEventOnly = makePlace.apply("eventonly", Map.of());
        offerings.create(Map.ofEntries(
                Map.entry("place_id", pEventOnly.toString()), Map.entry("type", "EVENT"), Map.entry("name", "Festival Ticket"),
                Map.entry("price_min", 150000), Map.entry("price_max", 150000), Map.entry("price_unit", "PER_ITEM"),
                Map.entry("price_status", "VERIFIED"), Map.entry("price_source_url", "https://example.invalid/ev"),
                Map.entry("source_url", "https://example.invalid/ev-festival"),
                Map.entry("price_verified_at", nowIso), Map.entry("status", "PUBLISHED"), Map.entry("currency", "VND"),
                Map.entry("schedules", List.of(Map.of("starts_at", "2027-02-01T08:00:00+07:00", "ends_at", "2027-02-01T18:00:00+07:00", "timezone", "Asia/Ho_Chi_Minh")))
        ), USER);

        var matched = places.search(Map.of("q", uniquePrefix, "minPrice", "100000", "maxPrice", "200000", "priceUnit", "PER_ITEM", "priceMatch", "OVERLAP", "limit", "50"));
        var matchedIds = matched.stream().map(r -> (UUID) r.get("place_id")).toList();
        assertThat(matchedIds).containsExactlyInAnyOrder(pOverlap, pTouch, pOpenHigh, pOpenLow);

        var withUnknown = places.search(Map.of("q", uniquePrefix, "minPrice", "100000", "maxPrice", "200000", "priceUnit", "PER_ITEM", "priceMatch", "OVERLAP", "includeUnknownPrice", "true", "limit", "50"));
        var withUnknownIds = withUnknown.stream().map(r -> (UUID) r.get("place_id")).toList();
        assertThat(withUnknownIds).containsExactlyInAnyOrder(pOverlap, pTouch, pOpenHigh, pOpenLow, pUnknown, pEventOnly);

        // FREE ignores priceUnit
        var freeRes = places.search(Map.of("q", uniquePrefix, "freeOnly", "true", "priceUnit", "PER_ITEM", "priceMatch", "OVERLAP", "limit", "50"));
        assertThat(freeRes.stream().map(r -> (UUID) r.get("place_id")).toList()).containsExactly(pFree);

        // P3-12: public representation strips price_source_note; admin keeps it
        var pub = vn.smarttravel.catalog.shared.web.Representations.place(places.place(pOverlap, true));
        var adm = vn.smarttravel.catalog.shared.web.Representations.placeAdmin(places.place(pOverlap, false));
        assertThat(pub).doesNotContainKey("price_source_note");
        assertThat(pub.get("price_source_url")).isEqualTo("https://example.invalid/m1");
        assertThat(adm.get("price_source_note")).isEqualTo("secret-note");

        // P3-09: validation errors -> 400
        assertThatThrownBy(() -> places.update(pOverlap, 2L, Map.of("price_min", -100), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThatThrownBy(() -> places.update(pOverlap, 2L, Map.of("price_min", 250000, "price_max", 100000), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThatThrownBy(() -> places.update(pOverlap, 2L, Map.of("price_unit", "PER_HOUR"), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThatThrownBy(() -> places.update(pUnknown, 2L, Map.of("price_status", "FREE"), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);

        // P3-16 (X9): null clearing on place and offering
        var clearedMax = new HashMap<String, Object>();
        clearedMax.put("price_max", null);
        var afterMaxNull = places.update(pOverlap, 2L, clearedMax, USER);
        assertThat(afterMaxNull.get("price_min")).isNotNull();
        assertThat(afterMaxNull.get("price_max")).isNull();
        assertThat(afterMaxNull.get("price_status")).isEqualTo("VERIFIED");

        var clearedAll = new HashMap<String, Object>();
        clearedAll.put("price_min", null);
        var afterAllNull = places.update(pOverlap, 3L, clearedAll, USER);
        assertThat(afterAllNull.get("price_min")).isNull();
        assertThat(afterAllNull.get("price_status")).isEqualTo("UNKNOWN");

        // P3-11 (P3-3): is_primary offering syncs to place, emits 1 non-duplicate row, rejects EVENT as primary
        assertThatThrownBy(() -> offerings.create(Map.of("place_id", pEventOnly.toString(), "type", "EVENT", "name", "Bad Primary", "is_primary", true, "status", "PUBLISHED", "currency", "VND",
                "schedules", List.of(Map.of("starts_at", "2027-03-01T08:00:00+07:00", "ends_at", "2027-03-01T18:00:00+07:00", "timezone", "Asia/Ho_Chi_Minh"))), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        var primaryOffer = offerings.create(Map.ofEntries(
                Map.entry("place_id", pOverlap.toString()), Map.entry("type", "SERVICE"), Map.entry("name", "Main Dish"),
                Map.entry("price_min", 45000), Map.entry("price_max", 85000), Map.entry("price_unit", "PER_ITEM"),
                Map.entry("price_status", "VERIFIED"), Map.entry("price_source_url", "https://example.invalid/main"),
                Map.entry("price_verified_at", nowIso), Map.entry("is_primary", true),
                Map.entry("status", "PUBLISHED"), Map.entry("currency", "VND")
        ), USER);
        UUID primId = (UUID) primaryOffer.get("offering_id");
        assertThat(((Number) places.place(pOverlap, false).get("price_min")).intValue()).isEqualTo(45000);
        assertThat(places.place(pOverlap, false).get("price_status")).isEqualTo("VERIFIED");

        // Verify emitted event does NOT duplicate primary offering price and omits price_source_note
        String latestEvt = db.queryForObject("SELECT payload::text FROM catalog.outbox_events WHERE event_type='catalog.place.pricing.changed.v1' AND aggregate_id=? ORDER BY aggregate_version DESC LIMIT 1", String.class, pOverlap.toString());
        assertThat(latestEvt).doesNotContain("price_source_note");
        try {
            var node = new ObjectMapper().readTree(latestEvt);
            assertThat(node.path("payload").path("items")).hasSize(1);
            assertThat(node.path("payload").path("items").get(0).path("offering_id").asText()).isEqualTo(primId.toString());
        } catch (Exception ex) {
            throw new RuntimeException(ex);
        }

        // Clearing price_min & price_max on offering via null resets offering price_status to UNKNOWN
        var clearOff = new HashMap<String, Object>();
        clearOff.put("price_min", null);
        clearOff.put("price_max", null);
        var afterOffClear = offerings.update(primId, 1L, clearOff);
        assertThat(afterOffClear.get("price_min")).isNull();
        assertThat(afterOffClear.get("price_status")).isEqualTo("UNKNOWN");

        // P3-13 (P3-4): legacy single price on create stays UNKNOWN
        assertThat(pUnknown).isNotNull();
        assertThat(places.place(pUnknown, false).get("price_status")).isEqualTo("UNKNOWN");
    }

    @Test void v15PlaceSourceRefsUniquenessMediaLicenseAndLocalTags() {
        var refs = context.getBean(vn.smarttravel.catalog.places.repository.PlaceSourceRefRepository.class);
        var mediaService = context.getBean(vn.smarttravel.catalog.media.service.MediaService.class);
        var mediaRepo = context.getBean(vn.smarttravel.catalog.media.repository.MediaRepository.class);

        var p1 = places.create(input("V15 Place One " + UUID.randomUUID().toString().substring(0, 6)), USER);
        UUID pid1 = (UUID) p1.get("place_id");
        places.update(pid1, 1L, Map.of("status", "PUBLISHED"), USER);
        var p2 = places.create(input("V15 Place Two " + UUID.randomUUID().toString().substring(0, 6)), USER);
        UUID pid2 = (UUID) p2.get("place_id");

        String extId = "osm:node:" + Math.abs(UUID.randomUUID().hashCode());

        // P5-01: upsert creates ref preserving osm:node:... format; repeat for same place is idempotent; different place throws 409.
        var createdRef = refs.upsert(Map.of("source", "geofabrik-osm", "external_id", extId, "place_id", pid1.toString(), "batch_id", "5A-local-01"), USER);
        assertThat(createdRef.get("external_id")).isEqualTo(extId);
        var updatedRef = refs.upsert(Map.of("source", "geofabrik-osm", "external_id", extId, "place_id", pid1.toString(), "batch_id", "5A-local-02"), USER);
        assertThat(updatedRef.get("source_ref_id")).isEqualTo(createdRef.get("source_ref_id"));
        assertThat(updatedRef.get("batch_id")).isEqualTo("5A-local-02");
        assertThatThrownBy(() -> refs.upsert(Map.of("source", "geofabrik-osm", "external_id", extId, "place_id", pid2.toString()), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .hasMessageContaining("409");

        // Direct DB duplicate insert must fail with UNIQUE constraint violation (23505).
        assertThatThrownBy(() -> db.update(
                "INSERT INTO catalog.place_source_refs(source_ref_id, source, external_id, place_id) VALUES (?, 'geofabrik-osm', ?, ?)",
                UUID.randomUUID(), extId, pid2))
                .isInstanceOf(org.springframework.dao.DuplicateKeyException.class);

        // P5-05: media_assets stores & public place() returns author, license, source_page_url; invalid URL rejected 400.
        byte[] validPng = Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
        assertThatThrownBy(() -> mediaService.upload(validPng, "image/png", USER, false, null, "Author", "CC-BY-SA-4.0", "javascript:alert(1)"))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .hasMessageContaining("400");
        @SuppressWarnings("unchecked")
        var uploaded = (Map<String, Object>) mediaService.upload(
                validPng, "image/png", USER, false, null,
                "Wikimedia Author", "CC-BY-SA-4.0", "https://commons.wikimedia.org/wiki/File:Example.jpg");
        UUID mediaId = (UUID) uploaded.get("media_id");
        mediaRepo.review(mediaId, USER, "APPROVED", "Licensed photo");
        db.update("INSERT INTO catalog.place_media(place_id, media_id, alt_text, sort_order) VALUES (?, ?, 'Front gate', 0)", pid1, mediaId);

        var pubPlace = vn.smarttravel.catalog.shared.web.Representations.place(places.place(pid1, true));
        @SuppressWarnings("unchecked")
        var mediaItems = (List<Map<String, Object>>) pubPlace.get("media");
        assertThat(mediaItems).hasSize(1);
        assertThat(mediaItems.getFirst().get("author")).isEqualTo("Wikimedia Author");
        assertThat(mediaItems.getFirst().get("license")).isEqualTo("CC-BY-SA-4.0");
        assertThat(mediaItems.getFirst().get("source_page_url")).isEqualTo("https://commons.wikimedia.org/wiki/File:Example.jpg");

        // P5-5: 5 local cultural tags exist alongside existing 'heritage'.
        var tagCodes = db.queryForList("SELECT code FROM catalog.tags WHERE code IS NOT NULL", String.class);
        assertThat(tagCodes).contains("heritage", "di-tich", "lang-nghe", "am-thuc-dia-phuong", "chua-dinh", "trai-nghiem-dia-phuong");
    }

    @Test void v16FestivalsScheduleStabilityGeoMatcherCancelAndClone() throws Exception {
        var taxonomy = context.getBean(TaxonomyRepository.class);
        var offerings = context.getBean(OfferingRepository.class);
        var festivals = context.getBean(vn.smarttravel.catalog.offerings.repository.FestivalRepository.class);

        UUID hcmcProv = (UUID) taxonomy.create("geographic-units", Map.of("name", "P6 TP.HCM Prov", "level", "PROVINCE", "code", "P6-HCMC", "valid_from", "2025-07-01"), USER).get("geographic_unit_id");
        UUID diAnUnit = (UUID) taxonomy.create("geographic-units", Map.of("name", "P6 Dĩ An", "level", "WARD", "parent_id", hcmcProv.toString(), "code", "P6-DIAN", "valid_from", "2025-07-01"), USER).get("geographic_unit_id");
        UUID otherProv = (UUID) taxonomy.create("geographic-units", Map.of("name", "P6 Khác", "level", "PROVINCE", "code", "P6-OTHER", "valid_from", "2025-07-01"), USER).get("geographic_unit_id");
        UUID destHcmc = (UUID) taxonomy.create("destinations", Map.of("name", "P6 TP.HCM", "geographic_unit_ids", List.of(hcmcProv.toString())), USER).get("destination_id");
        taxonomy.update("destinations", destHcmc, 1L, Map.of("status", "PUBLISHED"), USER);
        UUID destDiAn = (UUID) taxonomy.create("destinations", Map.of("name", "P6 Dĩ An Dest", "geographic_unit_ids", List.of(diAnUnit.toString())), USER).get("destination_id");
        taxonomy.update("destinations", destDiAn, 1L, Map.of("status", "PUBLISHED"), USER);
        UUID destOther = (UUID) taxonomy.create("destinations", Map.of("name", "P6 Khác Dest", "geographic_unit_ids", List.of(otherProv.toString())), USER).get("destination_id");
        taxonomy.update("destinations", destOther, 1L, Map.of("status", "PUBLISHED"), USER);

        var pInput = input("P6 Đình Dĩ An");
        pInput.put("geographic_unit_id", diAnUnit.toString());
        UUID placeDiAn = (UUID) places.create(pInput, USER).get("place_id");
        places.update(placeDiAn, 1L, Map.of("status", "PUBLISHED"), USER);
        UUID draftPlace = create("P6 Draft Venue");

        String s1Start = "2027-01-05T00:00:00+07:00";
        String s1End = "2027-01-06T00:00:00+07:00"; // all-day 05/01 -> 00:00 next day
        String s2Start = "2027-01-06T22:00:00+07:00";
        String s2End = "2027-01-07T02:00:00+07:00"; // overnight 06->07/01

        // P6-03: Publish rules require source_url, >= 1 ACTIVE schedule, and PUBLISHED venue.
        assertThatThrownBy(() -> offerings.create(Map.of(
                "place_id", placeDiAn.toString(), "type", "EVENT", "name", "No Source Fest",
                "status", "PUBLISHED", "schedules", List.of(Map.of("starts_at", s1Start, "ends_at", s1End))), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .hasMessageContaining("422");
        assertThatThrownBy(() -> offerings.create(Map.of(
                "place_id", placeDiAn.toString(), "type", "EVENT", "name", "No Sched Fest",
                "source_url", "https://example.invalid/fest", "status", "PUBLISHED", "schedules", List.of()), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .hasMessageContaining("422");
        assertThatThrownBy(() -> offerings.create(Map.of(
                "place_id", draftPlace.toString(), "type", "EVENT", "name", "Draft Venue Fest",
                "source_url", "https://example.invalid/fest", "status", "PUBLISHED",
                "schedules", List.of(Map.of("starts_at", s1Start, "ends_at", s1End))), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .hasMessageContaining("422");
        // Non-EVENT offerings preserve legacy 404 when their anchor place is unpublished (P03 F03).
        assertThatThrownBy(() -> offerings.create(Map.of(
                "place_id", draftPlace.toString(), "type", "ACTIVITY", "name", "Draft Venue Activity",
                "status", "PUBLISHED"), USER))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .hasMessageContaining("404");

        // Create & publish valid EVENT festival with 2 schedules.
        var created = offerings.create(Map.of(
                "place_id", placeDiAn.toString(), "destination_id", destHcmc.toString(), "type", "EVENT",
                "name", "Lễ hội P6 Dĩ An", "description", "Mô tả lễ hội",
                "source_url", "https://example.invalid/p6-fest", "lunar_note", "15 tháng Giêng âm lịch",
                "status", "PUBLISHED",
                "schedules", List.of(
                        Map.of("starts_at", s1Start, "ends_at", s1End),
                        Map.of("starts_at", s2Start, "ends_at", s2End))), USER);
        UUID festId = (UUID) created.get("offering_id");
        @SuppressWarnings("unchecked") var scheds = (List<Map<String, Object>>) created.get("schedules");
        assertThat(scheds).hasSize(2);
        UUID sid1 = (UUID) scheds.get(0).get("schedule_id");
        UUID sid2 = (UUID) scheds.get(1).get("schedule_id");

        // P6-02 (P6-3): updating with both schedule_ids preserves IDs; omitting 1/2 or sending empty or unknown throws 422.
        var updatedBoth = offerings.update(festId, 1L, Map.of("schedules", List.of(
                Map.of("schedule_id", sid1.toString(), "starts_at", s1Start, "ends_at", s1End),
                Map.of("schedule_id", sid2.toString(), "starts_at", s2Start, "ends_at", s2End))));
        @SuppressWarnings("unchecked") var schedsAfter = (List<Map<String, Object>>) updatedBoth.get("schedules");
        assertThat(schedsAfter).extracting(r -> r.get("schedule_id")).containsExactly(sid1, sid2);

        assertThatThrownBy(() -> offerings.update(festId, 2L, Map.of("schedules", List.of(
                Map.of("schedule_id", sid1.toString(), "starts_at", s1Start, "ends_at", s1End)))))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class).hasMessageContaining("422");
        assertThatThrownBy(() -> offerings.update(festId, 2L, Map.of("schedules", List.of())))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class).hasMessageContaining("422");
        assertThatThrownBy(() -> offerings.update(festId, 2L, Map.of("schedules", List.of(
                Map.of("schedule_id", sid1.toString(), "starts_at", s1Start, "ends_at", s1End),
                Map.of("schedule_id", sid2.toString(), "starts_at", s2Start, "ends_at", s2End),
                Map.of("schedule_id", UUID.randomUUID().toString(), "starts_at", s1Start, "ends_at", s1End)))))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class).hasMessageContaining("422");

        // P6-02b (X10): omitting schedules preserves existing schedules; archiving works without schedules.
        var renamed = offerings.update(festId, 2L, Map.of("name", "Lễ hội P6 Dĩ An v2"));
        assertThat(renamed.get("name_vi")).isEqualTo("Lễ hội P6 Dĩ An v2");
        @SuppressWarnings("unchecked") var schedsRenamed = (List<Map<String, Object>>) renamed.get("schedules");
        assertThat(schedsRenamed).extracting(r -> r.get("schedule_id")).containsExactly(sid1, sid2);
        offerings.archive(festId, 3L);
        offerings.update(festId, 4L, Map.of("status", "PUBLISHED"));

        // P6-02d (X10): destination_id update persists valid scope & rejects inconsistent scope with 422.
        var moved = offerings.update(festId, 5L, Map.of("destination_id", destDiAn.toString()));
        assertThat(moved.get("destination_id")).isEqualTo(destDiAn);
        assertThatThrownBy(() -> offerings.update(festId, 6L, Map.of("destination_id", destOther.toString())))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class).hasMessageContaining("422");

        // P6-02c (X10): cancel 1 schedule, keep CANCELLED history, and re-add new ACTIVE schedule at same starts_at.
        var afterCancelSched = festivals.cancelSchedule(festId, sid2, 6L, "Đổi lịch biểu diễn");
        @SuppressWarnings("unchecked") var schedsWithCancel = (List<Map<String, Object>>) afterCancelSched.get("schedules");
        assertThat(schedsWithCancel).hasSize(2);
        assertThat(schedsWithCancel.get(1).get("status")).isEqualTo("CANCELLED");

        var readded = offerings.update(festId, 7L, Map.of("schedules", List.of(
                Map.of("schedule_id", sid1.toString(), "starts_at", s1Start, "ends_at", s1End),
                Map.of("starts_at", s2Start, "ends_at", s2End))));
        @SuppressWarnings("unchecked") var schedsReadded = (List<Map<String, Object>>) readded.get("schedules");
        assertThat(schedsReadded).hasSize(3);

        // P6-05 (P6-4): inclusive VN from/to date window.
        assertThat(festivals.listPublic(null, destHcmc, null, "2027-01-04", "2027-01-04")).isEmpty();
        assertThat(festivals.listPublic(null, destHcmc, null, "2027-01-05", "2027-01-06"))
                .extracting(r -> r.get("offering_id")).contains(festId);
        assertThat(festivals.listPublic(null, destHcmc, null, "2027-01-07", "2027-01-07"))
                .extracting(r -> r.get("offering_id")).contains(festId);

        // P6-06 (P6-1): place in Dĩ An matches TP.HCM CONFIRMED; HCMC-only (no place) matches Dĩ An NEEDS_VERIFICATION.
        var hcmcWideOnly = offerings.create(Map.of(
                "destination_id", destHcmc.toString(), "type", "EVENT", "name", "Lễ hội TP.HCM Chung",
                "source_url", "https://example.invalid/hcmc", "status", "PUBLISHED",
                "schedules", List.of(Map.of("starts_at", s1Start, "ends_at", s1End))), USER);
        UUID hcmcFestId = (UUID) hcmcWideOnly.get("offering_id");
        var diAnQuery = festivals.listPublic(null, destDiAn, null, "2027-01-05", "2027-01-06");
        var confById = new HashMap<UUID, Object>();
        diAnQuery.forEach(r -> confById.put((UUID) r.get("offering_id"), r.get("match_confidence")));
        assertThat(confById.get(festId)).isEqualTo("CONFIRMED");
        assertThat(confById.get(hcmcFestId)).isEqualTo("NEEDS_VERIFICATION");
        assertThat(festivals.listPublic(null, destOther, null, "2027-01-05", "2027-01-06")).isEmpty();

        // P6-08: clone-next-year preserves lunar_note as DRAFT without source_url or schedules.
        var cloned = festivals.cloneNextYear(festId, USER);
        UUID clonedId = (UUID) cloned.get("offering_id");
        assertThat(cloned.get("status")).isEqualTo("DRAFT");
        assertThat(cloned.get("lunar_note")).isEqualTo("15 tháng Giêng âm lịch");
        assertThat(cloned.get("source_url")).isNull();
        assertThat((List<?>) cloned.get("schedules")).isEmpty();

        // P6-04 (P6-2): cancel requires reason; list hides CANCELLED & DRAFT; detail returns CANCELLED compact and 404 for DRAFT.
        assertThatThrownBy(() -> festivals.cancelFestival(festId, 8L, "   "))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class).hasMessageContaining("400");
        festivals.cancelFestival(festId, 8L, "Thời tiết xấu");
        assertThat(festivals.listPublic(null, destHcmc, null, "2027-01-05", "2027-01-07"))
                .extracting(r -> r.get("offering_id")).doesNotContain(festId, clonedId);
        assertThat(festivals.getPublic(festId).get("status")).isEqualTo("CANCELLED");
        assertThat(festivals.getPublic(festId).get("cancel_reason")).isEqualTo("Thời tiết xấu");
        assertThatThrownBy(() -> festivals.getPublic(clonedId))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class).hasMessageContaining("404");

        // Phase 7B PR 2 (X2, X7): verify catalog.festival.changed.v1 outbox events & revert-to-DRAFT emits HIDDEN with empty current_destinations.
        var ec = new vn.smarttravel.catalog.infrastructure.transport.service.EventContracts();
        var om = new com.fasterxml.jackson.databind.ObjectMapper();
        var emitted = db.queryForList(
                "SELECT aggregate_type, payload::text AS payload FROM catalog.outbox_events WHERE event_type='catalog.festival.changed.v1' AND aggregate_id=? ORDER BY aggregate_version ASC",
                festId.toString());
        assertThat(emitted).isNotEmpty();
        assertThat(emitted).allSatisfy(row -> assertThat(row.get("aggregate_type")).isEqualTo("festival"));
        for (var row : emitted) {
            ec.validateOutbound(om.readTree(row.get("payload").toString()));
        }
        assertThat(emitted.getLast().get("payload").toString()).contains("\"CANCELLED\"").contains("Thời tiết xấu");
        offerings.update(hcmcFestId, 1L, Map.of("status", "DRAFT"));
        var draftEvt = db.queryForObject(
                "SELECT payload::text FROM catalog.outbox_events WHERE event_type='catalog.festival.changed.v1' AND aggregate_id=? ORDER BY aggregate_version DESC LIMIT 1",
                String.class, hcmcFestId.toString());
        var draftNode = om.readTree(draftEvt);
        ec.validateOutbound(draftNode);
        assertThat(draftNode.path("payload").path("status").asText()).isEqualTo("HIDDEN");
        assertThat(draftNode.path("payload").path("current_destinations")).isEmpty();
    }
}
