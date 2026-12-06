\set ON_ERROR_STOP on
\prompt 'Enter the verified account UUID: ' owner_id
BEGIN;
WITH initialized AS (
    INSERT INTO owner_initialization (singleton, owner_id)
    SELECT TRUE, users.id FROM users
    JOIN user_roles ON user_roles.user_id = users.id
    JOIN roles ON roles.id = user_roles.role_id AND roles.name = 'USER'
    WHERE users.id = :'owner_id'::uuid AND users.status = 'ACTIVE'
      AND NOT EXISTS (
          SELECT 1 FROM user_roles existing JOIN roles r ON r.id = existing.role_id WHERE r.name = 'OWNER'
      )
    ON CONFLICT (singleton) DO NOTHING
    RETURNING owner_id
), granted AS (
    INSERT INTO user_roles (user_id, role_id)
    SELECT initialized.owner_id, roles.id FROM initialized CROSS JOIN roles WHERE roles.name = 'OWNER'
    RETURNING user_id
)
INSERT INTO security_audit_logs (actor_id, event)
SELECT user_id, 'OWNER_INITIALIZED' FROM granted
RETURNING actor_id AS initialized_owner;
COMMIT;
