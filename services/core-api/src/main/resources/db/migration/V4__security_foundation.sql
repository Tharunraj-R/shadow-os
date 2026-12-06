CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(254) NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND email <> ''),
    password_hash VARCHAR(255) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP CHECK (updated_at >= created_at)
);

CREATE TABLE roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE,
    approval_required BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE user_roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    role_id UUID NOT NULL REFERENCES roles(id),
    UNIQUE (user_id, role_id)
);

CREATE TABLE role_permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role_id UUID NOT NULL REFERENCES roles(id),
    permission_id UUID NOT NULL REFERENCES permissions(id),
    UNIQUE (role_id, permission_id)
);

CREATE TABLE security_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id UUID REFERENCES users(id),
    event TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX security_audit_recent_idx ON security_audit_logs(created_at DESC, id);

CREATE TABLE approval_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requesting_user_id UUID NOT NULL REFERENCES users(id),
    capability_id UUID NOT NULL REFERENCES permissions(id),
    action_description VARCHAR(1000) NOT NULL CHECK (btrim(action_description) <> ''),
    target_resource VARCHAR(1000) NOT NULL CHECK (btrim(target_resource) <> ''),
    risk_level TEXT NOT NULL CHECK (risk_level IN ('LOW','MEDIUM','HIGH')),
    state TEXT NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','APPROVED','REJECTED','EXPIRED','CANCELLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at),
    decided_at TIMESTAMPTZ,
    consumed_at TIMESTAMPTZ,
    CHECK ((state = 'PENDING') = (decided_at IS NULL)),
    CHECK (decided_at IS NULL OR decided_at >= created_at),
    CHECK (state <> 'APPROVED' OR decided_at < expires_at),
    CHECK (consumed_at IS NULL OR (state = 'APPROVED' AND consumed_at >= decided_at AND consumed_at < expires_at))
);
CREATE INDEX approval_user_state_idx ON approval_requests(requesting_user_id, state, expires_at);

CREATE TABLE owner_initialization (
    singleton BOOLEAN PRIMARY KEY CHECK (singleton),
    owner_id UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO roles (name) VALUES ('OWNER'), ('ADMIN'), ('USER');
INSERT INTO permissions (name) VALUES ('TASK_ACCESS'), ('SESSION_READ'), ('AUDIT_READ');
INSERT INTO permissions (name, approval_required) VALUES
    ('FILE_READ',true), ('FILE_WRITE',true), ('FILE_DELETE',true), ('BROWSER_READ',true),
    ('BROWSER_ACTION',true), ('COMPUTER_CONTROL',true), ('COMMAND_EXECUTION',true),
    ('CODE_EXECUTION',true), ('EXTERNAL_API_ACCESS',true), ('AGENT_EXECUTION',true);
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE p.name IN ('TASK_ACCESS', 'SESSION_READ')
   OR (p.name = 'AUDIT_READ' AND r.name IN ('OWNER', 'ADMIN'));
