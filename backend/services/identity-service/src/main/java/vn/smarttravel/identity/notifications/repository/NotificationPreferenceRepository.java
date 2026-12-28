package vn.smarttravel.identity.notifications.repository;

import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** Persistence for identity.notification_preferences (Plan 02 Phase 7B). */
@Repository
public class NotificationPreferenceRepository {
    private final JdbcTemplate db;

    public NotificationPreferenceRepository(JdbcTemplate db) {
        this.db = db;
    }

    public boolean isFestivalEnabled(UUID userId) {
        var rows = db.queryForList(
                "SELECT festival_notifications_enabled FROM identity.notification_preferences WHERE user_id = ?",
                Boolean.class, userId);
        return rows.isEmpty() || Boolean.TRUE.equals(rows.getFirst());
    }

    public Map<String, Object> setFestivalEnabled(UUID userId, boolean enabled) {
        db.update("""
                INSERT INTO identity.notification_preferences(user_id, festival_notifications_enabled, updated_at)
                VALUES (?, ?, now())
                ON CONFLICT (user_id) DO UPDATE SET
                  festival_notifications_enabled = EXCLUDED.festival_notifications_enabled,
                  updated_at = now()
                """, userId, enabled);
        return Map.of("festival_notifications_enabled", enabled);
    }
}
