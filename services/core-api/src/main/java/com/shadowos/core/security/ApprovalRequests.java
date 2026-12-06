package com.shadowos.core.security;

import java.time.Duration;
import java.util.UUID;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

@Service
@Profile("database")
class ApprovalRequests {
    enum State { PENDING, APPROVED, REJECTED, EXPIRED, CANCELLED }
    enum Risk { LOW, MEDIUM, HIGH }

    record Scope(String capability, String action, String target, Risk risk) {}

    private final JdbcClient db;

    ApprovalRequests(JdbcClient db) {
        this.db = db;
    }

    UUID request(UUID user, Scope scope, Duration validity) {
        if (validity.toSeconds() < 1 || validity.compareTo(Duration.ofMinutes(15)) > 0) {
            throw new IllegalArgumentException("Approval validity must be between 1 second and 15 minutes.");
        }
        return db.sql("""
                INSERT INTO approval_requests
                    (requesting_user_id, capability_id, action_description, target_resource, risk_level, created_at, expires_at)
                SELECT :user, p.id, :action, :target, :risk, statement_timestamp(), statement_timestamp() + :seconds * interval '1 second'
                FROM permissions p JOIN users u ON u.id = :user AND u.status = 'ACTIVE'
                WHERE p.name = :capability AND p.approval_required
                RETURNING id
                """).param("user", user).param("action", scope.action()).param("target", scope.target())
                .param("risk", scope.risk().name()).param("seconds", validity.toSeconds())
                .param("capability", scope.capability()).query(UUID.class).single();
    }

    boolean decide(UUID user, UUID request, State decision) {
        if (decision != State.APPROVED && decision != State.REJECTED && decision != State.CANCELLED) {
            throw new IllegalArgumentException("Invalid user decision.");
        }
        return db.sql("""
                UPDATE approval_requests SET state = :decision, decided_at = clock_timestamp()
                WHERE id = :id AND requesting_user_id = :user AND state = 'PENDING'
                  AND expires_at > clock_timestamp()
                  AND EXISTS (SELECT 1 FROM users WHERE id = :user AND status = 'ACTIVE')
                """).param("decision", decision.name()).param("id", request).param("user", user).update() == 1;
    }

    int expirePending() {
        return db.sql("""
                UPDATE approval_requests SET state = 'EXPIRED', decided_at = clock_timestamp()
                WHERE state = 'PENDING' AND expires_at <= statement_timestamp()
                """).update();
    }

    boolean consume(UUID user, UUID request, Scope scope) {
        return db.sql("""
                UPDATE approval_requests SET consumed_at = clock_timestamp()
                WHERE id = :id AND requesting_user_id = :user AND state = 'APPROVED' AND consumed_at IS NULL
                  AND expires_at > clock_timestamp() AND action_description = :action AND target_resource = :target
                  AND risk_level = :risk AND capability_id = (SELECT id FROM permissions WHERE name = :capability AND approval_required)
                  AND EXISTS (SELECT 1 FROM users WHERE id = :user AND status = 'ACTIVE')
                """).param("id", request).param("user", user).param("action", scope.action())
                .param("target", scope.target()).param("risk", scope.risk().name())
                .param("capability", scope.capability()).update() == 1;
    }
}
