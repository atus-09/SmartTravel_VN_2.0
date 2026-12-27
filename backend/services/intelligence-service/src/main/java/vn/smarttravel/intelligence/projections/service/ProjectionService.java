package vn.smarttravel.intelligence.projections.service;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import vn.smarttravel.intelligence.projections.repository.ProjectionRepository;

@Service
public class ProjectionService {
    private final ProjectionRepository repository;
    private final ApplicationEventPublisher events;
    public ProjectionService(ProjectionRepository repository){this(repository,null);}
    @Autowired public ProjectionService(ProjectionRepository repository,ApplicationEventPublisher events){this.repository=repository;this.events=events;}
    public void userLock(UUID user){repository.userLock(user);}
    public void guardActor(UUID user){repository.guardActor(user);}
    public boolean tombstoned(UUID user){return repository.tombstoned(user);}
    public Optional<JsonNode> profile(UUID user){return repository.profile(user);}
    @Transactional public boolean consume(JsonNode event){
        boolean applied=repository.consume(event);
        if(applied && events!=null){
            String type=event.path("event_type").asText();
            if(Set.of("catalog.place.pricing.changed.v1","catalog.place.upserted.v1","catalog.place.visibility-changed.v1").contains(type)){
                String rawPlace=event.path("payload").path("place_id").asText(null);
                UUID placeId=rawPlace!=null&&!rawPlace.isBlank()?UUID.fromString(rawPlace):null;
                events.publishEvent(new PricingProjectionChangedEvent(placeId));
            }
        }
        return applied;
    }
    @Transactional public int rebuild(UUID actor,JsonNode snapshot){return repository.rebuild(actor,snapshot);}
    @Transactional public int rebuild(UUID actor,String source,JsonNode snapshot){return repository.rebuild(actor,source,snapshot);}
    public void purge(UUID user,boolean tombstone){repository.purge(user,tombstone);}
    public void purgeHistory(UUID user){repository.purgeHistory(user);}
    public void revokeModels(){repository.revokeModels();}
    public void publish(String type,String aggregate,String id,long version,Object payload,UUID causation){repository.publish(type,aggregate,id,version,payload,causation);}
    public void audit(UUID actor,String entity,String id,String action,Object value){repository.audit(actor,entity,id,action,value);}
}
