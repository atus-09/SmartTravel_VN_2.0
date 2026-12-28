package vn.smarttravel.catalog.offerings.controller;

import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import vn.smarttravel.catalog.offerings.service.FestivalService;
import vn.smarttravel.catalog.shared.web.Representations;
import vn.smarttravel.catalog.shared.web.VersionHeaders;

/** Public & admin HTTP endpoints for local festivals (Plan 02 Phase 6). */
@RestController
public class FestivalController {
    private final FestivalService service;

    public FestivalController(FestivalService service) {
        this.service = service;
    }

    private UUID admin(Jwt jwt) {
        var roles = jwt.getClaimAsStringList("roles");
        if (roles == null || !roles.contains("ADMIN")) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        }
        return UUID.fromString(jwt.getSubject());
    }

    @GetMapping("/api/v1/festivals")
    Object list(
            @RequestParam(required = false) UUID destinationId,
            @RequestParam(required = false) UUID geographicUnitId,
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to) {
        var items = service.listPublic(null, destinationId, geographicUnitId, from, to).stream()
                .map(row -> Representations.festivalPublic(row, Objects.toString(row.get("match_confidence"), "CONFIRMED")))
                .toList();
        return Representations.page(items);
    }

    @GetMapping("/api/v1/places/{placeId}/festivals")
    Object byPlace(
            @PathVariable UUID placeId,
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to) {
        var items = service.listPublic(placeId, null, null, from, to).stream()
                .map(row -> Representations.festivalPublic(row, "CONFIRMED"))
                .toList();
        return Representations.page(items);
    }

    @GetMapping("/api/v1/festivals/{festivalId}")
    Object get(@PathVariable UUID festivalId) {
        var row = service.getPublic(festivalId);
        if ("CANCELLED".equals(row.get("status"))) {
            return Representations.festivalCancelledCompact(row);
        }
        return Representations.festivalPublic(row, "CONFIRMED");
    }

    @PostMapping("/api/v1/admin/festivals/{festivalId}/cancel")
    Object cancel(
            @AuthenticationPrincipal Jwt jwt,
            @PathVariable UUID festivalId,
            @RequestHeader(value = "If-Match", required = false) String version,
            @RequestBody Map<String, Object> body) {
        admin(jwt);
        return Representations.offeringAdmin(
                service.cancelFestival(festivalId, VersionHeaders.parse(version), Objects.toString(body.get("reason"), null)));
    }

    @PostMapping("/api/v1/admin/festivals/{festivalId}/schedules/{scheduleId}/cancel")
    Object cancelSchedule(
            @AuthenticationPrincipal Jwt jwt,
            @PathVariable UUID festivalId,
            @PathVariable UUID scheduleId,
            @RequestHeader(value = "If-Match", required = false) String version,
            @RequestBody Map<String, Object> body) {
        admin(jwt);
        return Representations.offeringAdmin(
                service.cancelSchedule(festivalId, scheduleId, VersionHeaders.parse(version), Objects.toString(body.get("reason"), null)));
    }

    @PostMapping("/api/v1/admin/festivals/{festivalId}/clone-next-year")
    @ResponseStatus(HttpStatus.CREATED)
    Object cloneNextYear(
            @AuthenticationPrincipal Jwt jwt,
            @PathVariable UUID festivalId) {
        UUID actor = admin(jwt);
        return Representations.offeringAdmin(service.cloneNextYear(festivalId, actor));
    }
}
