package vn.smarttravel.catalog.offerings.service;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;
import vn.smarttravel.catalog.offerings.repository.FestivalRepository;

/** Application service for public and admin festival operations (Plan 02 Phase 6). */
@Service
public class FestivalService {
    private final FestivalRepository repo;

    public FestivalService(FestivalRepository repo) {
        this.repo = repo;
    }

    public List<Map<String, Object>> listPublic(
            UUID placeId, UUID destinationId, UUID geographicUnitId, String from, String to) {
        return repo.listPublic(placeId, destinationId, geographicUnitId, from, to);
    }

    public Map<String, Object> getPublic(UUID festivalId) {
        return repo.getPublic(festivalId);
    }

    public Map<String, Object> cancelFestival(UUID festivalId, long version, String reason) {
        return repo.cancelFestival(festivalId, version, reason);
    }

    public Map<String, Object> cancelSchedule(UUID festivalId, UUID scheduleId, long version, String reason) {
        return repo.cancelSchedule(festivalId, scheduleId, version, reason);
    }

    public Map<String, Object> cloneNextYear(UUID festivalId, UUID actor) {
        return repo.cloneNextYear(festivalId, actor);
    }
}
