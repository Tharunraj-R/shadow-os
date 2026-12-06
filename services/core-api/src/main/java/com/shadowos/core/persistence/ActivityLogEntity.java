package com.shadowos.core.persistence;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "activity_logs")
class ActivityLogEntity {
    @Id
    private UUID id;

    private UUID taskId;

    private UUID ownerId;

    @Column(nullable = false, columnDefinition = "text")
    private String message;

    @Column(nullable = false)
    private Instant createdAt;

    protected ActivityLogEntity() {
    }

    ActivityLogEntity(UUID owner, UUID taskId, String message) {
        id = UUID.randomUUID();
        ownerId = owner;
        this.taskId = taskId;
        this.message = message;
        createdAt = Instant.now();
    }

    TaskDtos.Activity response() {
        return new TaskDtos.Activity(id, taskId, message, createdAt);
    }
}
