package com.shadowos.core.persistence;

import static org.springframework.http.HttpStatus.NOT_FOUND;

import java.util.List;
import java.util.UUID;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
@Profile("database")
class TaskService {
    private final TaskRepository tasks;
    private final ActivityService activity;

    TaskService(TaskRepository tasks, ActivityService activity) {
        this.tasks = tasks;
        this.activity = activity;
    }

    @Transactional(readOnly = true)
    public TaskDtos.Results<TaskDtos.Task> list(UUID owner, TaskDtos.Listing listing) {
        return TaskDtos.Results.from(tasks.search(owner, listing.search(), listing.completed() != null,
                Boolean.TRUE.equals(listing.completed()), listing.page()).map(TaskEntity::response));
    }

    @Transactional(readOnly = true)
    public TaskDtos.Task get(UUID owner, UUID id) {
        return tasks.findByIdAndOwnerId(id, owner).orElseThrow(TaskService::missing).response();
    }

    @Transactional
    public TaskDtos.Task create(UUID owner, TaskDtos.Create request) {
        return insert(owner, request.title(), false);
    }

    @Transactional
    public TaskDtos.Task patch(UUID owner, UUID id, TaskDtos.Patch request) {
        TaskEntity task = tasks.findForWrite(id, owner).orElseThrow(TaskService::missing);
        TaskDtos.Task before = task.response();
        if (request.title() != null && !request.title().equals(before.title())) {
            task.rename(request.title());
            activity.record(owner, id, "Edited", request.title());
        }
        if (request.completed() != null && request.completed() != before.completed()) {
            task.setCompleted(request.completed());
            activity.record(owner, id, request.completed() ? "Completed" : "Reopened", task.response().title());
        }
        return task.response();
    }

    @Transactional
    public void delete(UUID owner, UUID id) {
        TaskEntity task = tasks.findForWrite(id, owner).orElseThrow(TaskService::missing);
        activity.record(owner, null, "Deleted", task.response().title());
        tasks.delete(task);
    }

    @Transactional
    public TaskDtos.ImportResult importTasks(UUID owner, List<TaskDtos.Import> entries) {
        int imported = 0;
        for (TaskDtos.Import entry : entries) {
            if (tasks.claimImport(owner, entry.sourceId()) == 1) {
                insert(owner, entry.title(), entry.completed());
                imported++;
            }
        }
        return new TaskDtos.ImportResult(imported, entries.size() - imported);
    }

    private TaskDtos.Task insert(UUID owner, String title, boolean completed) {
        TaskDtos.Task task = tasks.save(new TaskEntity(owner, title, completed)).response();
        activity.record(owner, task.id(), "Created", title);
        if (completed) activity.record(owner, task.id(), "Completed", title);
        return task;
    }

    private static ResponseStatusException missing() {
        return new ResponseStatusException(NOT_FOUND, "Task not found.");
    }
}
