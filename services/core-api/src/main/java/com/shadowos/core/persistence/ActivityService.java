package com.shadowos.core.persistence;

import java.util.UUID;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Profile("database")
class ActivityService {
    private final ActivityLogRepository logs;

    ActivityService(ActivityLogRepository logs) {
        this.logs = logs;
    }

    @Transactional(readOnly = true)
    public TaskDtos.Results<TaskDtos.Activity> list(UUID owner, TaskDtos.Listing listing) {
        return TaskDtos.Results.from(logs.findAllByOwnerId(owner, listing.page()).map(ActivityLogEntity::response));
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void record(UUID owner, UUID taskId, String action, String title) {
        logs.save(new ActivityLogEntity(owner, taskId, action + " task: " + title));
    }
}
