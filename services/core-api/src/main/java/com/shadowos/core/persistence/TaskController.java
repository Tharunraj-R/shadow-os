package com.shadowos.core.persistence;

import com.shadowos.core.api.ApiPaths;
import java.net.URI;
import java.util.Optional;
import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping(ApiPaths.V1 + "/tasks")
class TaskController {
    private final Optional<TaskService> service;

    TaskController(Optional<TaskService> service) {
        this.service = service;
    }

    @GetMapping
    TaskDtos.Results<TaskDtos.Task> list(@AuthenticationPrincipal UUID owner, @RequestParam MultiValueMap<String, String> params) {
        return tasks().list(owner, TaskDtos.Listing.parse(params, true));
    }

    @GetMapping("/{id}")
    TaskDtos.Task get(@AuthenticationPrincipal UUID owner, @PathVariable String id) {
        return tasks().get(owner, TaskDtos.uuid(id));
    }

    @PostMapping(consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<TaskDtos.Task> create(@AuthenticationPrincipal UUID owner, @RequestBody JsonNode body) {
        TaskDtos.Task task = tasks().create(owner, TaskDtos.create(body));
        return ResponseEntity.created(URI.create(ApiPaths.V1 + "/tasks/" + task.id())).body(task);
    }

    @PatchMapping(path = "/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    TaskDtos.Task patch(@AuthenticationPrincipal UUID owner, @PathVariable String id, @RequestBody JsonNode body) {
        return tasks().patch(owner, TaskDtos.uuid(id), TaskDtos.patch(body));
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@AuthenticationPrincipal UUID owner, @PathVariable String id) {
        tasks().delete(owner, TaskDtos.uuid(id));
    }

    @PostMapping(path = "/import", consumes = MediaType.APPLICATION_JSON_VALUE)
    TaskDtos.ImportResult importTasks(@AuthenticationPrincipal UUID owner, @RequestBody JsonNode body) {
        return tasks().importTasks(owner, TaskDtos.imports(body));
    }

    private TaskService tasks() {
        return service.orElseThrow(TaskController::unconfigured);
    }

    static ResponseStatusException unconfigured() {
        return new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "PostgreSQL is not configured.");
    }
}
