package vn.smarttravel.identity.notifications.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.networknt.schema.JsonSchema;
import com.networknt.schema.JsonSchemaFactory;
import com.networknt.schema.SpecVersion;
import java.util.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import vn.smarttravel.identity.notifications.client.CommunityContributionClient;
import vn.smarttravel.identity.notifications.repository.NotificationPreferenceRepository;
import vn.smarttravel.identity.notifications.repository.NotificationRepository;
import vn.smarttravel.identity.security.service.CurrentUser;

/**
 * Transactional notification consumer for registered notification events on Identity.
 * Performs Draft 2020-12 schema validation, never copies arbitrary producer text/URLs,
 * never holds DB transactions during external HTTP lookups, and locks users in ascending UUID order (FOR UPDATE).
 */
@Service
public class NotificationConsumer {
    private static final Map<String, String> TITLES = Map.of(
            "catalog.business-claim.reviewed.v1", "Yêu cầu xác minh doanh nghiệp đã được cập nhật",
            "community.review.changed.v1", "Đánh giá của bạn đã được cập nhật",
            "community.review.reported.v1", "Đánh giá mới được báo cáo",
            "trip.changed.v1", "Lịch trình của bạn đã được cập nhật",
            "trip.festival.notification.requested.v1", "Cập nhật lễ hội trong chuyến đi của bạn",
            "catalog.contribution.applied.v1", "Đóng góp địa điểm của bạn đã được áp dụng",
            "catalog.contribution.rejected.v1", "Đóng góp địa điểm chưa thể áp dụng",
            "intelligence.model.deployed.v1", "Mô hình gợi ý mới đã được triển khai");

    private static final Map<String, String> REJECTED_REASON_CONTRIBUTOR = Map.of(
            "VERSION_CONFLICT", "Phiên bản địa điểm đã thay đổi trước khi áp dụng; cần cập nhật lại bản mới nhất.",
            "PROTECTED_FIELD_CONFLICT", "Trường thông tin đang được bảo vệ bởi quản trị viên hoặc chủ sở hữu đã xác minh.",
            "INVALID_FIELDS", "Dữ liệu địa điểm không đáp ứng quy tắc chuẩn hóa của danh mục.",
            "SOURCE_REVOKED", "Nguồn dữ liệu liên quan đã bị thu hồi quyền lưu trữ.");

    private static final Map<String, String> REJECTED_REASON_REVIEWER = Map.of(
            "VERSION_CONFLICT", "Phiên bản địa điểm đã thay đổi trước khi áp dụng; vui lòng rebase và duyệt lại.",
            "PROTECTED_FIELD_CONFLICT", "Xung đột trường được bảo vệ khi áp dụng vào Catalog; cần kiểm tra và xử lý lại.",
            "INVALID_FIELDS", "Dữ liệu đóng góp không vượt qua kiểm tra hợp lệ của Catalog; cần rà soát lại.",
            "SOURCE_REVOKED", "Nguồn dữ liệu liên quan đã bị thu hồi quyền lưu trữ.");

    private final Map<String, JsonSchema> schemas = new HashMap<>();
    private final ObjectMapper json;
    private final NotificationRepository repository;
    private final CurrentUser current;
    private final TransactionTemplate tx;
    private final CommunityContributionClient communityClient;
    private final boolean notifyReviewerOnRejection;
    private final NotificationPreferenceRepository preferences;

    public NotificationConsumer(
            ObjectMapper json,
            NotificationRepository repository,
            CurrentUser current,
            TransactionTemplate tx) {
        this(json, repository, current, tx, null, true, null);
    }

    public NotificationConsumer(
            ObjectMapper json,
            NotificationRepository repository,
            CurrentUser current,
            TransactionTemplate tx,
            CommunityContributionClient communityClient,
            boolean notifyReviewerOnRejection) {
        this(json, repository, current, tx, communityClient, notifyReviewerOnRejection, null);
    }

    @Autowired
    public NotificationConsumer(
            ObjectMapper json,
            NotificationRepository repository,
            CurrentUser current,
            TransactionTemplate tx,
            CommunityContributionClient communityClient,
            @Value("${identity.notifications.notify-reviewer-on-rejection:true}") boolean notifyReviewerOnRejection,
            NotificationPreferenceRepository preferences) {
        this.json = json;
        this.repository = repository;
        this.current = current;
        this.tx = tx;
        this.communityClient = communityClient;
        this.notifyReviewerOnRejection = notifyReviewerOnRejection;
        this.preferences = preferences;
        var factory = JsonSchemaFactory.getInstance(SpecVersion.VersionFlag.V202012);
        for (String type : TITLES.keySet()) {
            try (var stream = new ClassPathResource("contracts/events/" + type + ".schema.json").getInputStream()) {
                schemas.put(type, factory.getSchema(json.readTree(stream)));
            } catch (Exception e) {
                throw new IllegalStateException("Missing frozen notification schema: " + type, e);
            }
        }
    }

    public Set<String> supportedEventTypes() {
        return Collections.unmodifiableSet(schemas.keySet());
    }

    public void accept(JsonNode envelope) {
        String type = envelope.path("event_type").asText();
        var schema = schemas.get(type);
        if (schema == null || !schema.validate(envelope).isEmpty()) {
            throw new IllegalArgumentException("Invalid notification event");
        }
        switch (type) {
            case "catalog.business-claim.reviewed.v1", "community.review.changed.v1", "trip.changed.v1" ->
                    acceptStandardSingleUser(type, envelope);
            case "community.review.reported.v1" -> acceptReviewReported(envelope);
            case "catalog.contribution.applied.v1" -> acceptContributionApplied(envelope);
            case "catalog.contribution.rejected.v1" -> acceptContributionRejected(envelope);
            case "trip.festival.notification.requested.v1" -> acceptTripFestivalNotification(envelope);
            case "intelligence.model.deployed.v1" -> acceptModelDeployed(envelope);
            default -> throw new IllegalArgumentException("Unsupported notification event type");
        }
    }

    private void acceptStandardSingleUser(String type, JsonNode envelope) {
        var payload = envelope.get("payload");
        UUID event = UUID.fromString(envelope.get("event_id").asText());
        UUID aggregate = UUID.fromString(envelope.get("aggregate_id").asText());
        String entity = type.startsWith("catalog.") ? "claim_id" : type.startsWith("trip.") ? "trip_id" : "review_id";
        if (!aggregate.toString().equals(payload.get(entity).asText())
                || envelope.get("aggregate_version").asLong() != payload.get("version").asLong()) {
            throw new IllegalArgumentException("Inconsistent notification event");
        }
        UUID user = UUID.fromString(payload.get(type.startsWith("catalog.") ? "owner_user_id" : "user_id").asText());
        tx.executeWithoutResult(status -> {
            // Same lock order as API mutations; inactive/missing recipient must not create an FK failure.
            Map<String, Object> account;
            try {
                account = current.lockUser(user);
            } catch (vn.smarttravel.identity.shared.exception.IdentityException e) {
                account = null;
            }
            if (!repository.claim(event)) return;
            if (!CurrentUser.active(account)) return;
            if (!repository.advance(type, aggregate, envelope.get("aggregate_version").asLong())) return;
            // Never copy arbitrary producer text, URLs or profiles into the user's notification payload.
            repository.create(user, event, type, encode(Map.of("title", TITLES.get(type), "object_id", aggregate)));
        });
    }

    private void acceptReviewReported(JsonNode envelope) {
        var payload = envelope.get("payload");
        UUID event = UUID.fromString(envelope.get("event_id").asText());
        UUID report = UUID.fromString(payload.get("report_id").asText());
        UUID review = UUID.fromString(payload.get("review_id").asText());
        long version = payload.get("version").asLong();
        if (!report.toString().equals(envelope.get("aggregate_id").asText())
                || envelope.get("aggregate_version").asLong() != version
                || !"OPEN".equals(payload.path("status").asText())) {
            throw new IllegalArgumentException("Inconsistent review report event");
        }
        var notification = new LinkedHashMap<String, Object>();
        notification.put("title", TITLES.get("community.review.reported.v1"));
        notification.put("body", "Một đánh giá địa điểm vừa được báo cáo. Vui lòng xem hàng chờ kiểm duyệt.");
        notification.put("category", "REVIEW");
        notification.put("status_badge", "OPEN");
        notification.put("object_id", report);
        notification.put("review_id", review);
        String encoded = encode(notification);

        tx.executeWithoutResult(status -> {
            var locked = repository.lockUsersForUpdate(repository.findActiveAdminIds());
            if (!repository.claim(event)) return;
            for (var entry : locked.entrySet()) {
                if ("ACTIVE".equals(entry.getValue())) {
                    // Reports are an in-app admin alert; do not enqueue email for every report.
                    repository.create(entry.getKey(), event, "community.review.reported.v1", encoded, false);
                }
            }
        });
    }

    private void acceptContributionApplied(JsonNode envelope) {
        var payload = envelope.get("payload");
        UUID event = UUID.fromString(envelope.get("event_id").asText());
        UUID aggregate = UUID.fromString(envelope.get("aggregate_id").asText());
        UUID contributionId = UUID.fromString(payload.get("contribution_id").asText());
        UUID commandId = UUID.fromString(payload.get("command_id").asText());
        UUID placeId = UUID.fromString(payload.get("place_id").asText());
        long version = payload.get("version").asLong();
        if (!aggregate.equals(contributionId) || envelope.get("aggregate_version").asLong() != version) {
            throw new IllegalArgumentException("Inconsistent contribution applied event");
        }
        // Fast-path read-only dedup check outside write TX to avoid redundant HTTP lookup on redelivery.
        if (repository.isProcessed(event)) {
            return;
        }
        if (communityClient == null) {
            throw new IllegalStateException("Community contribution lookup client is unavailable");
        }
        var ownerOpt = communityClient.lookup(contributionId, commandId);

        var notifPayload = new LinkedHashMap<String, Object>();
        notifPayload.put("title", TITLES.get("catalog.contribution.applied.v1"));
        notifPayload.put("body", "Đóng góp của bạn đã được cập nhật vào danh mục SmartTravel.");
        notifPayload.put("category", "CONTRIBUTE");
        notifPayload.put("status_badge", "APPLIED");
        notifPayload.put("object_id", contributionId);
        notifPayload.put("place_id", placeId);
        notifPayload.put("version", version);
        String encoded = encode(notifPayload);

        tx.executeWithoutResult(status -> {
            if (ownerOpt.isEmpty()) {
                repository.claim(event);
                return;
            }
            UUID recipient = ownerOpt.get().userId();
            var locked = repository.lockUsersForUpdate(List.of(recipient));
            if (!repository.claim(event)) return;
            if (!"ACTIVE".equals(locked.get(recipient))) return;
            if (!repository.advance("catalog.contribution.applied.v1", contributionId, version)) return;
            repository.create(recipient, event, "catalog.contribution.applied.v1", encoded);
        });
    }

    private void acceptContributionRejected(JsonNode envelope) {
        var payload = envelope.get("payload");
        UUID event = UUID.fromString(envelope.get("event_id").asText());
        UUID aggregate = UUID.fromString(envelope.get("aggregate_id").asText());
        UUID contributionId = UUID.fromString(payload.get("contribution_id").asText());
        UUID commandId = UUID.fromString(payload.get("command_id").asText());
        if (!aggregate.equals(contributionId) || envelope.get("aggregate_version").asLong() < 1) {
            throw new IllegalArgumentException("Inconsistent contribution rejected event");
        }
        if (repository.isProcessed(event)) {
            return;
        }
        if (communityClient == null) {
            throw new IllegalStateException("Community contribution lookup client is unavailable");
        }
        var ownerOpt = communityClient.lookup(contributionId, commandId);

        String rawCode = payload.get("error_code").asText("");
        String safeCode = REJECTED_REASON_CONTRIBUTOR.containsKey(rawCode) ? rawCode : "OTHER";
        String contributorBody = REJECTED_REASON_CONTRIBUTOR.getOrDefault(
                safeCode, "Đóng góp chưa thể áp dụng vào danh mục hệ thống.");
        String reviewerBody = REJECTED_REASON_REVIEWER.getOrDefault(
                safeCode, "Đóng góp đã duyệt chưa thể áp dụng vào Catalog; cần kiểm tra lại.");

        var contributorPayload = new LinkedHashMap<String, Object>();
        contributorPayload.put("title", TITLES.get("catalog.contribution.rejected.v1"));
        contributorPayload.put("body", contributorBody);
        contributorPayload.put("category", "CONTRIBUTE");
        contributorPayload.put("status_badge", "REJECTED");
        contributorPayload.put("error_code", safeCode);
        contributorPayload.put("object_id", contributionId);
        String encodedContributor = encode(contributorPayload);

        var reviewerPayload = new LinkedHashMap<String, Object>();
        reviewerPayload.put("title", "Đóng góp đã duyệt gặp lỗi khi áp dụng vào Catalog");
        reviewerPayload.put("body", reviewerBody);
        reviewerPayload.put("category", "CONTRIBUTE");
        reviewerPayload.put("status_badge", "APPLY_FAILED");
        reviewerPayload.put("error_code", safeCode);
        reviewerPayload.put("object_id", contributionId);
        String encodedReviewer = encode(reviewerPayload);

        tx.executeWithoutResult(status -> {
            if (ownerOpt.isEmpty()) {
                repository.claim(event);
                return;
            }
            var owner = ownerOpt.get();
            UUID contributorId = owner.userId();
            UUID reviewerId = (notifyReviewerOnRejection && owner.approvedBy() != null && !owner.approvedBy().equals(contributorId))
                    ? owner.approvedBy() : null;
            var targets = new ArrayList<UUID>();
            targets.add(contributorId);
            if (reviewerId != null) targets.add(reviewerId);

            // Lock sorted ascending UUIDs (FOR UPDATE); do NOT use notification_streams.advance for rejected events.
            var locked = repository.lockUsersForUpdate(targets);
            if (!repository.claim(event)) return;
            if ("ACTIVE".equals(locked.get(contributorId))) {
                repository.create(contributorId, event, "catalog.contribution.rejected.v1", encodedContributor);
            }
            if (reviewerId != null && "ACTIVE".equals(locked.get(reviewerId))) {
                repository.create(reviewerId, event, "catalog.contribution.rejected.v1", encodedReviewer);
            }
        });
    }

    private void acceptModelDeployed(JsonNode envelope) {
        var payload = envelope.get("payload");
        UUID event = UUID.fromString(envelope.get("event_id").asText());
        UUID aggregate = UUID.fromString(envelope.get("aggregate_id").asText());
        UUID modelVersionId = UUID.fromString(payload.get("model_version_id").asText());
        UUID deploymentId = UUID.fromString(payload.get("deployment_id").asText());
        String useCase = payload.get("use_case").asText();
        if (!aggregate.equals(modelVersionId) || envelope.get("aggregate_version").asLong() < 1) {
            throw new IllegalArgumentException("Inconsistent model deployed event");
        }
        var notifPayload = new LinkedHashMap<String, Object>();
        notifPayload.put("title", TITLES.get("intelligence.model.deployed.v1"));
        notifPayload.put("body", "Phiên bản mô hình cho nhóm gợi ý địa điểm (" + useCase + ") đã chuyển sang trạng thái hoạt động.");
        notifPayload.put("category", "SYSTEM");
        notifPayload.put("status_badge", "DEPLOYED");
        notifPayload.put("use_case", useCase);
        notifPayload.put("object_id", modelVersionId);
        notifPayload.put("deployment_id", deploymentId);
        String encoded = encode(notifPayload);

        tx.executeWithoutResult(status -> {
            List<UUID> adminIds = repository.findActiveAdminIds();
            Map<UUID, String> locked = repository.lockUsersForUpdate(adminIds);
            // Do NOT use notification_streams.advance so re-deployments/rollbacks of the same model_version_id are delivered.
            if (!repository.claim(event)) return;
            for (var entry : locked.entrySet()) {
                if ("ACTIVE".equals(entry.getValue())) {
                    repository.create(entry.getKey(), event, "intelligence.model.deployed.v1", encoded);
                }
            }
        });
    }

    private void acceptTripFestivalNotification(JsonNode envelope) {
        var payload = envelope.get("payload");
        UUID event = UUID.fromString(envelope.get("event_id").asText());
        UUID aggregate = UUID.fromString(envelope.get("aggregate_id").asText());
        UUID tripId = UUID.fromString(payload.get("trip_id").asText());
        UUID userId = UUID.fromString(payload.get("user_id").asText());
        UUID festivalId = UUID.fromString(payload.get("festival_id").asText());
        UUID sourceEventId = UUID.fromString(payload.get("source_event_id").asText());
        String kind = payload.get("notification_kind").asText();
        String destName = payload.get("destination_name").asText();
        String festName = payload.get("festival_name").asText();
        String matchedFrom = payload.get("matched_from").asText();
        String matchedUntil = payload.get("matched_until").asText();
        if (!aggregate.equals(tripId) || envelope.get("aggregate_version").asLong() < 1) {
            throw new IllegalArgumentException("Inconsistent trip festival notification event");
        }
        String title = switch (kind) {
            case "CANCELLED_ADDED_ITEM" -> "Lễ hội trong lịch trình đã bị hủy";
            case "UPDATED" -> "Lễ hội trong chuyến đi có thay đổi";
            default -> "Có lễ hội mới trùng với chuyến đi";
        };
        String body = switch (kind) {
            case "CANCELLED_ADDED_ITEM" -> festName + " tại " + destName + " đã bị hủy. Mục lịch trình vẫn được giữ để bạn điều chỉnh.";
            case "UPDATED" -> festName + " tại " + destName + " vừa cập nhật lịch hoặc địa điểm.";
            default -> festName + " diễn ra tại " + destName + " trong thời gian bạn ở đó.";
        };
        var notifPayload = new LinkedHashMap<String, Object>();
        notifPayload.put("title", title);
        notifPayload.put("body", body);
        notifPayload.put("category", "TRIP");
        notifPayload.put("status_badge", "CANCELLED_ADDED_ITEM".equals(kind) ? "CANCELLED" : "UPDATED".equals(kind) ? "UPDATED" : "ACTIVE");
        notifPayload.put("object_id", tripId);
        notifPayload.put("trip_id", tripId);
        notifPayload.put("festival_id", festivalId);
        notifPayload.put("notification_kind", kind);
        notifPayload.put("destination_name", destName);
        notifPayload.put("festival_name", festName);
        notifPayload.put("matched_from", matchedFrom);
        notifPayload.put("matched_until", matchedUntil);
        String encoded = encode(notifPayload);

        tx.executeWithoutResult(status -> {
            Map<String, Object> account;
            try {
                account = current.lockUser(userId);
            } catch (vn.smarttravel.identity.shared.exception.IdentityException e) {
                account = null;
            }
            if (!repository.claim(event)) return;
            if (!CurrentUser.active(account)) return;
            if (preferences != null && !preferences.isFestivalEnabled(userId)) return;
            // Q6 & dedup: always use repository.create with deterministic source_event_id and enqueueEmail=false.
            repository.create(userId, sourceEventId, "trip.festival.notification.requested.v1", encoded, false);
        });
    }

    private String encode(Map<String, Object> payload) {
        try {
            return json.writeValueAsString(payload);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Cannot encode notification", e);
        }
    }
}
