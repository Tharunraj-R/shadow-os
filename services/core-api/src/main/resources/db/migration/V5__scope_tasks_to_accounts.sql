ALTER TABLE tasks ADD COLUMN owner_id UUID REFERENCES users(id);
ALTER TABLE activity_logs ADD COLUMN owner_id UUID REFERENCES users(id);
CREATE INDEX tasks_owner_created_idx ON tasks(owner_id, created_at DESC);
CREATE INDEX activity_owner_created_idx ON activity_logs(owner_id, created_at DESC);

CREATE TABLE account_task_imports (
    owner_id UUID NOT NULL REFERENCES users(id),
    source_id UUID NOT NULL,
    PRIMARY KEY (owner_id, source_id)
);
