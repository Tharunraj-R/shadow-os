package com.shadowos.core.security;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Profile("database")
class Accounts {
    private final JdbcClient db;

    Accounts(JdbcClient db) {
        this.db = db;
    }

    record Account(UUID id, String email, String passwordHash, boolean active) {}
    record ProfileView(UUID id, String email, List<String> roles, List<String> permissions) {}
    record AuditEvent(UUID id, UUID actorId, String event, java.time.Instant createdAt) {}
    record Capability(String name, boolean approvalRequired) {}

    Optional<Account> byEmail(String email) {
        return db.sql("""
                SELECT id, email, password_hash, status = 'ACTIVE' AS active FROM users WHERE email = :email
                """).param("email", email).query(Account.class).optional();
    }

    Optional<ProfileView> profile(UUID id) {
        return db.sql("SELECT email FROM users WHERE id = :id AND status = 'ACTIVE'")
                .param("id", id).query(String.class).optional().map(email -> new ProfileView(id, email,
                        names("SELECT r.name FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = :id ORDER BY r.name", id),
                        names("""
                              SELECT DISTINCT p.name FROM permissions p
                              JOIN role_permissions rp ON rp.permission_id = p.id
                              JOIN user_roles ur ON ur.role_id = rp.role_id
                              WHERE ur.user_id = :id AND NOT p.approval_required ORDER BY p.name
                              """, id)));
    }

    private List<String> names(String sql, UUID id) {
        return db.sql(sql).param("id", id).query(String.class).list();
    }

    @Transactional
    public Optional<UUID> register(String email, String hash) {
        var id = db.sql("""
                INSERT INTO users (email, password_hash) VALUES (:email, :hash)
                ON CONFLICT (email) DO NOTHING RETURNING id
                """).param("email", email).param("hash", hash).query(UUID.class).optional();
        id.ifPresent(user -> {
            int assigned = db.sql("""
                    INSERT INTO user_roles (user_id, role_id)
                    SELECT :user, id FROM roles WHERE name = 'USER'
                    """).param("user", user).update();
            if (assigned != 1) throw new IllegalStateException("Missing registration role");
            audit(user, "REGISTERED");
        });
        return id;
    }

    void audit(UUID actor, String event) {
        db.sql("INSERT INTO security_audit_logs (actor_id, event) VALUES (:actor, :event)")
                .param("actor", actor).param("event", event).update();
    }

    List<AuditEvent> audits() {
        return db.sql("SELECT id, actor_id, event, created_at FROM security_audit_logs ORDER BY created_at DESC, id LIMIT 100")
                .query((row, index) -> new AuditEvent(row.getObject("id", UUID.class),
                        row.getObject("actor_id", UUID.class), row.getString("event"),
                        row.getTimestamp("created_at").toInstant())).list();
    }

    List<Capability> capabilities() {
        return db.sql("SELECT name, approval_required FROM permissions WHERE approval_required ORDER BY name")
                .query(Capability.class).list();
    }

    @Transactional
    public boolean claim(UUID actor, UUID task, UUID recipient) {
        int updated = db.sql("""
                UPDATE tasks SET owner_id = :recipient
                WHERE id = :task AND owner_id IS NULL
                  AND EXISTS (SELECT 1 FROM users WHERE id = :recipient AND status = 'ACTIVE')
                  AND EXISTS (SELECT 1 FROM owner_initialization oi JOIN users u ON u.id = oi.owner_id
                              JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
                              WHERE u.id = :actor AND u.status = 'ACTIVE' AND r.name = 'OWNER')
                """).param("actor", actor).param("task", task).param("recipient", recipient).update();
        if (updated == 0) return false;
        db.sql("UPDATE activity_logs SET owner_id = :recipient WHERE task_id = :task AND owner_id IS NULL")
                .param("task", task).param("recipient", recipient).update();
        audit(actor, "LEGACY_TASK_CLAIMED " + task + " " + recipient);
        return true;
    }
}
