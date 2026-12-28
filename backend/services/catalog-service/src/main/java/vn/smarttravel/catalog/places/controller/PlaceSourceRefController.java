package vn.smarttravel.catalog.places.controller;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import vn.smarttravel.catalog.places.service.PlaceSourceRefService;
import vn.smarttravel.catalog.shared.web.Representations;

@RestController
public class PlaceSourceRefController {
    private final PlaceSourceRefService service;

    public PlaceSourceRefController(PlaceSourceRefService service) {
        this.service = service;
    }

    private UUID requireAdmin(Jwt jwt) {
        var roles = jwt.getClaimAsStringList("roles");
        if (roles == null || !roles.contains("ADMIN")) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        }
        return UUID.fromString(jwt.getSubject());
    }

    @GetMapping("/api/v1/admin/place-source-refs")
    Map<String, Object> list(@AuthenticationPrincipal Jwt jwt, @RequestParam Map<String, String> filters) {
        requireAdmin(jwt);
        List<Map<String, Object>> rows = service.list(filters).stream()
                .map(Representations::placeSourceRef)
                .toList();
        return Representations.page(rows);
    }

    @PostMapping("/api/v1/admin/place-source-refs")
    @ResponseStatus(HttpStatus.CREATED)
    Map<String, Object> upsert(@AuthenticationPrincipal Jwt jwt, @RequestBody Map<String, Object> body) {
        UUID actor = requireAdmin(jwt);
        return Representations.placeSourceRef(service.upsert(body, actor));
    }
}
