-- Plan 02 Phase 7B: per-user festival notification preference (no IF NOT EXISTS).
CREATE TABLE identity.notification_preferences (
    user_id uuid PRIMARY KEY REFERENCES identity.users(user_id) ON DELETE CASCADE,
    festival_notifications_enabled boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON identity.notification_preferences TO identity_runtime;
