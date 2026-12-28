package vn.smarttravel.trip.itinerary.client;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import static org.assertj.core.api.Assertions.*;

class CatalogAdapterTests {
    @Test void destinationUsesContractCollectionAndOpaqueCursorInsteadOfNonexistentDetailRoute() throws Exception {
        var json=new ObjectMapper();var target=UUID.randomUUID();var queries=new ArrayList<String>();
        var server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/api/v1/destinations",exchange->{
            queries.add(exchange.getRequestURI().toString());
            boolean second=exchange.getRequestURI().getRawQuery().contains("cursor=");
            var body=new LinkedHashMap<String,Object>();
            body.put("items",List.of(Map.of("destination_id",second?target.toString():UUID.randomUUID().toString(),"status","ACTIVE","name","Synthetic destination","version",1)));
            body.put("next_cursor",second?null:"opaque+/= cursor");
            byte[] bytes=json.writeValueAsBytes(body);exchange.sendResponseHeaders(200,bytes.length);exchange.getResponseBody().write(bytes);exchange.close();
        });server.start();
        try {
            var adapter=new CatalogAdapter(json,"http://127.0.0.1:"+server.getAddress().getPort(),"fixture",vn.smarttravel.trip.shared.http.WorkloadTokens.disabled());
            assertThat(adapter.destination(target).get("destination_id")).isEqualTo(target.toString());
            assertThat(queries).hasSize(2);assertThat(queries.getFirst()).isEqualTo("/api/v1/destinations?limit=100");
            assertThat(queries.getLast()).contains("cursor=opaque%2B%2F%3D+cursor");
        } finally { server.stop(0); }
    }
    @Test void missingDestinationAndRepeatedCursorFailClosed() throws Exception {
        var json=new ObjectMapper();var cycle=new java.util.concurrent.atomic.AtomicBoolean();
        var server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/api/v1/destinations",exchange->{
            var body=new LinkedHashMap<String,Object>();body.put("items",List.of());body.put("next_cursor",cycle.get()?"repeat":null);
            byte[] bytes=json.writeValueAsBytes(body);exchange.sendResponseHeaders(200,bytes.length);exchange.getResponseBody().write(bytes);exchange.close();
        });server.start();
        try {
            var adapter=new CatalogAdapter(json,"http://127.0.0.1:"+server.getAddress().getPort(),"fixture",vn.smarttravel.trip.shared.http.WorkloadTokens.disabled());
            assertThatThrownBy(()->adapter.destination(UUID.randomUUID())).isInstanceOfSatisfying(ResponseStatusException.class,e->assertThat(e.getStatusCode().value()).isEqualTo(422));
            cycle.set(true);
            assertThatThrownBy(()->adapter.destination(UUID.randomUUID())).isInstanceOfSatisfying(ResponseStatusException.class,e->assertThat(e.getStatusCode().value()).isEqualTo(503));
        } finally { server.stop(0); }
    }
    @Test void placesBatchChunksBy15AndSkipsUnpublishedOrInvalidRows() throws Exception {
        var json=new ObjectMapper();var chunkSizes=new ArrayList<Integer>();
        List<UUID> ids=new ArrayList<>();for(int i=0;i<18;i++)ids.add(UUID.randomUUID());
        UUID unpublished=ids.get(1),nonVnd=ids.get(2),badCoords=ids.get(3);
        var server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/internal/v1/places/batch",exchange->{
            var req=json.readTree(exchange.getRequestBody());
            var arr=req.path("ids");chunkSizes.add(arr.size());
            var items=new ArrayList<Map<String,Object>>();
            for(var node:arr){
                UUID pid=UUID.fromString(node.asText());
                if(pid.equals(ids.get(0)))continue; // missing
                items.add(Map.of(
                    "place_id",pid.toString(),
                    "name",pid.equals(badCoords)?"Bad":"Valid "+pid,
                    "status",pid.equals(unpublished)?"HIDDEN":"PUBLISHED",
                    "currency",pid.equals(nonVnd)?"USD":"VND",
                    "source_version",1,
                    "latitude",pid.equals(badCoords)?120.0:16.06,
                    "longitude",108.22
                ));
            }
            byte[] bytes=json.writeValueAsBytes(Map.of("items",items,"missing_ids",List.of()));
            exchange.sendResponseHeaders(200,bytes.length);exchange.getResponseBody().write(bytes);exchange.close();
        });server.start();
        try {
            var adapter=new CatalogAdapter(json,"http://127.0.0.1:"+server.getAddress().getPort(),"fixture",vn.smarttravel.trip.shared.http.WorkloadTokens.disabled());
            var found=adapter.placesBatch(ids);
            assertThat(chunkSizes).containsExactly(15,3);
            assertThat(found).hasSize(14).doesNotContainKeys(ids.get(0),unpublished,nonVnd,badCoords);
        } finally { server.stop(0); }
    }
    @Test void listFestivalsReadsAllPagesWithLimit20AndGuardsCursorCycles() throws Exception {
        var json=new ObjectMapper();var queries=new ArrayList<String>();
        var cycle=new java.util.concurrent.atomic.AtomicBoolean();
        var server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/api/v1/festivals",exchange->{
            String q=exchange.getRequestURI().getRawQuery();queries.add(q);
            var items=new ArrayList<Map<String,Object>>();
            if(cycle.get()){
                var body=new LinkedHashMap<String,Object>();body.put("items",List.of());body.put("next_cursor","loop");
                byte[] bytes=json.writeValueAsBytes(body);exchange.sendResponseHeaders(200,bytes.length);exchange.getResponseBody().write(bytes);exchange.close();return;
            }
            boolean page2=q!=null&&q.contains("cursor=page2");
            int count=page2?1:20;
            for(int i=0;i<count;i++)items.add(Map.of("festival_id",UUID.randomUUID().toString(),"name","Festival "+(page2?21:i+1)));
            var body=new LinkedHashMap<String,Object>();body.put("items",items);body.put("next_cursor",page2?null:"page2");
            byte[] bytes=json.writeValueAsBytes(body);exchange.sendResponseHeaders(200,bytes.length);exchange.getResponseBody().write(bytes);exchange.close();
        });server.start();
        try {
            var adapter=new CatalogAdapter(json,"http://127.0.0.1:"+server.getAddress().getPort(),"fixture",vn.smarttravel.trip.shared.http.WorkloadTokens.disabled());
            var all=adapter.listFestivalsForDestination(UUID.randomUUID(),java.time.LocalDate.of(2027,1,5),java.time.LocalDate.of(2027,1,6));
            assertThat(all).hasSize(21);
            assertThat(queries).hasSize(2);
            assertThat(queries.getFirst()).contains("limit=20").contains("from=2027-01-05").contains("to=2027-01-06");
            assertThat(queries.getLast()).contains("cursor=page2");
            cycle.set(true);
            assertThatThrownBy(()->adapter.listFestivalsForDestination(UUID.randomUUID(),java.time.LocalDate.of(2027,1,5),java.time.LocalDate.of(2027,1,6)))
                .isInstanceOfSatisfying(ResponseStatusException.class,e->assertThat(e.getStatusCode().value()).isEqualTo(503));
        } finally { server.stop(0); }
    }
    @Test void getFestivalDistinguishes200And404And503() throws Exception {
        var json=new ObjectMapper();var okId=UUID.randomUUID();var missingId=UUID.randomUUID();var downId=UUID.randomUUID();
        var server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/api/v1/festivals/",exchange->{
            String p=exchange.getRequestURI().getPath();
            if(p.endsWith(okId.toString())){
                byte[] bytes=json.writeValueAsBytes(Map.of("festival_id",okId.toString(),"status","CANCELLED","cancel_reason","Rain"));
                exchange.sendResponseHeaders(200,bytes.length);exchange.getResponseBody().write(bytes);
            } else if(p.endsWith(missingId.toString())){
                exchange.sendResponseHeaders(404,-1);
            } else {
                exchange.sendResponseHeaders(503,-1);
            }
            exchange.close();
        });server.start();
        try {
            var adapter=new CatalogAdapter(json,"http://127.0.0.1:"+server.getAddress().getPort(),"fixture",vn.smarttravel.trip.shared.http.WorkloadTokens.disabled());
            assertThat(adapter.getFestival(okId)).isPresent().get().extracting(m->m.get("status")).isEqualTo("CANCELLED");
            assertThat(adapter.getFestival(missingId)).isEmpty();
            assertThatThrownBy(()->adapter.getFestival(downId))
                .isInstanceOfSatisfying(ResponseStatusException.class,e->assertThat(e.getStatusCode().value()).isEqualTo(503));
        } finally { server.stop(0); }
    }
}
