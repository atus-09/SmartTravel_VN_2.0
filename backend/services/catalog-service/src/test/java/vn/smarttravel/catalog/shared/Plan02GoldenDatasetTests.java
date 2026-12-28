package vn.smarttravel.catalog.shared;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.*;

import static org.assertj.core.api.Assertions.assertThat;

class Plan02GoldenDatasetTests {
    private static final Path FIXTURE_PATH = Path.of("../../contracts/fixtures/plan02-golden.json");
    private static final Set<String> PRICE_UNITS = Set.of("PER_ITEM", "PER_PERSON", "PER_TICKET", "PER_VISIT", "PER_NIGHT");
    private static final Set<String> PRICE_STATUSES = Set.of("UNKNOWN", "FREE", "VERIFIED");

    static JsonNode loadFixture() throws Exception {
        assertThat(FIXTURE_PATH).exists();
        return new ObjectMapper().readTree(Files.readString(FIXTURE_PATH));
    }

    static void assertSameIdSet(Collection<String> expected, Collection<String> actual) {
        assertThat(Set.copyOf(actual)).isEqualTo(Set.copyOf(expected));
    }

    private static boolean matchesPriceOverlap(JsonNode entry, Integer minPrice, Integer maxPrice, String unit) {
        String status = entry.get("price_status").asText();
        if (!status.equals("VERIFIED") && !status.equals("FREE")) return false;
        if (!entry.path("currency").asText().equals("VND")) return false;
        if (entry.path("price_unit").isNull() || !entry.path("price_unit").asText().equals(unit)) return false;
        int effectiveMin = entry.path("price_min").isNull() ? 0 : entry.get("price_min").asInt();
        Integer effectiveMax = entry.path("price_max").isNull() ? null : entry.get("price_max").asInt();
        if (maxPrice != null && effectiveMin > maxPrice) return false;
        if (minPrice != null && effectiveMax != null && effectiveMax < minPrice) return false;
        return true;
    }

    private static boolean overlapsHalfOpen(String startA, String endA, String startB, String endB) {
        OffsetDateTime a0 = OffsetDateTime.parse(startA);
        OffsetDateTime a1 = OffsetDateTime.parse(endA);
        OffsetDateTime b0 = OffsetDateTime.parse(startB);
        OffsetDateTime b1 = OffsetDateTime.parse(endB);
        return a0.isBefore(b1) && b0.isBefore(a1);
    }

    @Test
    void geoCasesAndBoundarySetsAreComplete() throws Exception {
        JsonNode root = loadFixture();
        JsonNode geo = root.get("geo");
        UUID.fromString(geo.get("country").get("geographic_unit_id").asText());

        // 1 province + 168 wards = 169 unit codes
        assertThat(geo.get("hcm_wards")).hasSize(168);
        assertThat(geo.get("hcm_all_unit_ids")).hasSize(169);
        Set<String> hcmUnique = new HashSet<>();
        geo.get("hcm_all_unit_ids").forEach(n -> {
            UUID.fromString(n.asText());
            hcmUnique.add(n.asText());
        });
        assertThat(hcmUnique).hasSize(169);

        // Boundary ID lists: 101, 169, 256, 257
        for (int size : List.of(101, 169, 256, 257)) {
            JsonNode ids = geo.get("boundary_id_sets").get(String.valueOf(size));
            assertThat(ids).isNotNull().hasSize(size);
            Set<String> unique = new HashSet<>();
            ids.forEach(n -> {
                UUID.fromString(n.asText());
                unique.add(n.asText());
            });
            assertThat(unique).hasSize(size);
        }

        // Same-name places in 2 different provinces with distinct short addresses
        JsonNode sameName = geo.get("same_name_places");
        assertThat(sameName).hasSize(2);
        assertThat(sameName.get(0).get("name_vi").asText()).isEqualTo(sameName.get(1).get("name_vi").asText());
        assertThat(sameName.get(0).get("province_id").asText()).isNotEqualTo(sameName.get(1).get("province_id").asText());
        assertThat(sameName.get(0).get("address").asText()).isNotEqualTo(sameName.get(1).get("address").asText());

        // Multi-ward destination, province-wide destination, and place in 2 destinations
        JsonNode destinations = geo.get("destinations");
        assertThat(destinations.get(0).get("geographic_unit_ids").size()).isGreaterThan(1);
        assertThat(destinations).anySatisfy(d -> assertThat(d.get("covers_entire_province").asBoolean()).isTrue());
        assertThat(geo.get("place_in_two_destinations").get("destination_ids")).hasSize(2);
    }

    @Test
    void pricingCasesEnforceFiveUnitsMandatorySourceAndNoCrossJoin() throws Exception {
        JsonNode root = loadFixture();
        JsonNode cases = root.get("pricing").get("cases");
        Set<String> seenUnits = new HashSet<>();
        Set<String> seenKinds = new HashSet<>();

        for (JsonNode c : cases) {
            UUID.fromString(c.get("place_id").asText());
            String status = c.get("price_status").asText();
            assertThat(PRICE_STATUSES).contains(status);
            seenKinds.add(c.get("kind").asText());
            if (!c.get("price_unit").isNull()) {
                String unit = c.get("price_unit").asText();
                assertThat(PRICE_UNITS).contains(unit);
                seenUnits.add(unit);
            }
            if (status.equals("VERIFIED") || status.equals("FREE")) {
                assertThat(c.get("price_source_url").asText()).startsWith("https://example.invalid/");
                assertThat(c.get("price_source_note").asText()).isNotBlank();
                OffsetDateTime.parse(c.get("price_verified_at").asText());
            }
            if (!c.get("price_min").isNull() && !c.get("price_max").isNull()) {
                assertThat(c.get("price_max").asInt()).isGreaterThanOrEqualTo(c.get("price_min").asInt());
            }
        }
        assertThat(seenUnits).containsExactlyInAnyOrderElementsOf(PRICE_UNITS);
        assertThat(seenKinds).contains("SINGLE", "RANGE", "OPEN_ABOVE", "OPEN_BELOW", "FREE", "UNKNOWN", "WRONG_UNIT");

        // Multi-offering place (50k and 250k PER_ITEM) must NOT match [100k, 200k] by cross-joining offerings
        JsonNode multi = root.get("pricing").get("multi_offering_place");
        JsonNode offerings = multi.get("offerings");
        assertThat(offerings).hasSize(2);
        long primaryCount = 0;
        boolean anyMatchesProbe = false;
        int probeMin = multi.get("cross_join_probe").get("min_price").asInt();
        int probeMax = multi.get("cross_join_probe").get("max_price").asInt();
        String probeUnit = multi.get("cross_join_probe").get("price_unit").asText();
        for (JsonNode o : offerings) {
            UUID.fromString(o.get("offering_id").asText());
            if (o.get("is_primary").asBoolean()) primaryCount++;
            assertThat(o.get("price_source_url").asText()).startsWith("https://example.invalid/");
            assertThat(o.get("price_source_note").asText()).isNotBlank();
            OffsetDateTime.parse(o.get("price_verified_at").asText());
            if (matchesPriceOverlap(o, probeMin, probeMax, probeUnit)) anyMatchesProbe = true;
        }
        assertThat(primaryCount).isEqualTo(1);
        assertThat(anyMatchesProbe).isEqualTo(multi.get("cross_join_probe").get("expected_match").asBoolean());
    }

    @Test
    void tripAndFiveAnGiangFestivalsFollowHalfOpenVietnamTimezoneSemantics() throws Exception {
        JsonNode root = loadFixture();
        JsonNode tf = root.get("trip_and_festivals");
        JsonNode trip = tf.get("trip");
        assertThat(trip.get("start_date").asText()).isEqualTo("2027-01-01");
        assertThat(trip.get("end_date").asText()).isEqualTo("2027-01-06");
        JsonNode anGiangLeg = trip.get("legs").get(1);
        assertThat(anGiangLeg.get("start_date").asText()).isEqualTo("2027-01-05");
        assertThat(anGiangLeg.get("end_date").asText()).isEqualTo("2027-01-06");

        String winStart = tf.get("an_giang_leg_window").get("starts_at").asText();
        String winEnd = tf.get("an_giang_leg_window").get("ends_at").asText();
        JsonNode festivals = tf.get("an_giang_festivals");
        assertThat(festivals).hasSize(5);

        List<Boolean> actualOverlaps = new ArrayList<>();
        List<Boolean> expectedOverlaps = new ArrayList<>();
        for (JsonNode f : festivals) {
            UUID.fromString(f.get("offering_id").asText());
            UUID.fromString(f.get("schedule_id").asText());
            assertThat(f.get("starts_at").asText()).endsWith("+07:00");
            assertThat(f.get("ends_at").asText()).endsWith("+07:00");
            actualOverlaps.add(overlapsHalfOpen(f.get("starts_at").asText(), f.get("ends_at").asText(), winStart, winEnd));
            expectedOverlaps.add(f.get("expected_overlap_an_giang_leg").asBoolean());
        }
        assertThat(actualOverlaps).isEqualTo(expectedOverlaps).containsExactly(false, false, true, true, false);
        assertSameIdSet(List.of("a", "b"), List.of("b", "a"));

        // Confirm migration sequence matches approved numbering
        JsonNode migrations = root.get("rules").get("migrations");
        assertThat(migrations.get("catalog")).extracting(JsonNode::asText).containsExactly(
                "V12__category_codes_and_price_unit.sql",
                "V13__destination_aliases.sql",
                "V14__place_and_offering_pricing.sql",
                "V15__place_source_refs_media_license_and_local_tags.sql",
                "V16__festival_offerings_and_schedules.sql"
        );
        assertThat(migrations.get("intelligence").get(0).asText()).isEqualTo("V13__place_pricing_projection.sql");
        assertThat(migrations.get("trip").get(0).asText()).isEqualTo("V10__trip_festival_matches.sql");
        assertThat(migrations.get("identity").get(0).asText()).isEqualTo("V10__notification_preferences.sql");
    }
}
