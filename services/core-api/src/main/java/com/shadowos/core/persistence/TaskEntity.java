package com.shadowos.core.persistence;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "tasks")
class TaskEntity {
    @Id
    private UUID id;

    private UUID ownerId;

    @Column(nullable = false, length = 200)
    private String title;

    @Column(nullable = false)
    private boolean completed;

    @Column(nullable = false)
    private Instant createdAt;

    @Column(nullable = false)
    private Instant updatedAt;

    protected TaskEntity() {
    }

    TaskEntity(UUID owner, String title, boolean completed) {
        id = UUID.randomUUID();
        this.title = title;
        this.completed = completed;
        ownerId = owner;
        createdAt = Instant.now();
        updatedAt = createdAt;
    }

    void rename(String title) {
        this.title = title;
        touch();
    }

    void setCompleted(boolean completed) {
        this.completed = completed;
        touch();
    }

    private void touch() {
        Instant now = Instant.now();
        if (now.isAfter(updatedAt)) updatedAt = now;
    }

    TaskDtos.Task response() {
        return new TaskDtos.Task(id, title, completed, createdAt, updatedAt);
    }
}
