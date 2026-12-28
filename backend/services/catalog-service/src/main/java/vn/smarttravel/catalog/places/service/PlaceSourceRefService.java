package vn.smarttravel.catalog.places.service;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;
import vn.smarttravel.catalog.places.repository.PlaceSourceRefRepository;

@Service
public class PlaceSourceRefService {
    private final PlaceSourceRefRepository repo;

    public PlaceSourceRefService(PlaceSourceRefRepository repo) {
        this.repo = repo;
    }

    public List<Map<String, Object>> list(Map<String, String> filters) {
        return repo.list(filters);
    }

    public Map<String, Object> upsert(Map<String, Object> input, UUID actor) {
        return repo.upsert(input, actor);
    }
}
