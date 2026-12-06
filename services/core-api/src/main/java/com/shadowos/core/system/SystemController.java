package com.shadowos.core.system;

import com.shadowos.core.ai.AiGateway;
import com.shadowos.core.api.ApiPaths;
import org.springframework.boot.availability.ApplicationAvailability;
import org.springframework.boot.availability.ReadinessState;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping(ApiPaths.V1)
class SystemController {
    private final ApplicationAvailability availability;
    private final DatabaseHealth databaseHealth;
    private final AiGateway ai;

    SystemController(ApplicationAvailability availability, DatabaseHealth databaseHealth, AiGateway ai) {
        this.availability = availability;
        this.databaseHealth = databaseHealth;
        this.ai = ai;
    }

    @GetMapping("/health")
    ResponseEntity<HealthResponse> health() {
        BackendStatus status = backendStatus();
        HttpStatus httpStatus = status == BackendStatus.UP ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE;
        return ResponseEntity.status(httpStatus).body(new HealthResponse(status));
    }

    @GetMapping("/system/status")
    SystemStatus systemStatus() {
        return new SystemStatus(backendStatus(), ai.status(), databaseHealth.status());
    }

    private BackendStatus backendStatus() {
        return availability.getReadinessState() == ReadinessState.ACCEPTING_TRAFFIC
                ? BackendStatus.UP : BackendStatus.OUT_OF_SERVICE;
    }

    enum BackendStatus { UP, OUT_OF_SERVICE }

    record HealthResponse(BackendStatus status) {
    }

    record SystemStatus(BackendStatus backend, AiGateway.Status aiEngine, DatabaseHealth.Status database) {
    }
}
