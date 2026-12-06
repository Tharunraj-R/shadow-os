package com.shadowos.core.persistence;

import com.shadowos.core.api.ApiPaths;
import java.util.Optional;
import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class ActivityController {
    private final Optional<ActivityService> service;

    ActivityController(Optional<ActivityService> service) {
        this.service = service;
    }

    @GetMapping(ApiPaths.V1 + "/activity")
    TaskDtos.Results<TaskDtos.Activity> list(@AuthenticationPrincipal UUID owner, @RequestParam MultiValueMap<String, String> params) {
        return service.orElseThrow(TaskController::unconfigured).list(owner, TaskDtos.Listing.parse(params, false));
    }
}
