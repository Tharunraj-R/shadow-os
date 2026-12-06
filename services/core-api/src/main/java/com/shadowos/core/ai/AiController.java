package com.shadowos.core.ai;

import com.shadowos.core.api.ApiPaths;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.UUID;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import tools.jackson.databind.node.ObjectNode;

@RestController
@RequestMapping(ApiPaths.V1 + "/ai")
final class AiController {
    private final AiGateway gateway;
    private final AiEngineClient client;
    private final AiProperties settings;

    AiController(AiGateway gateway, AiEngineClient client, AiProperties settings) {
        this.gateway = gateway;
        this.client = client;
        this.settings = settings;
    }

    @GetMapping("/status")
    GatewayStatus status(HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        return new GatewayStatus(gateway.status(), settings.defaultProvider(), settings.defaultModel());
    }

    @GetMapping("/providers")
    AiGateway.Providers providers(HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        return gateway.providers();
    }

    @GetMapping("/models")
    AiGateway.Models models(HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        return gateway.models();
    }

    @PostMapping(path = "/chat", consumes = MediaType.APPLICATION_JSON_VALUE)
    ObjectNode chat(HttpServletRequest request, HttpServletResponse response, @AuthenticationPrincipal UUID account) {
        ChatInput input = input(request, account);
        response.setHeader("Cache-Control", "no-store");
        return gateway.chat(input);
    }

    @PostMapping(path = "/chat/stream", consumes = MediaType.APPLICATION_JSON_VALUE)
    StreamingResponseBody stream(HttpServletRequest request, HttpServletResponse response,
                                 @AuthenticationPrincipal UUID account) {
        ChatInput input = input(request, account);
        response.setHeader("Cache-Control", "no-store");
        return output -> {
            var stream = new AiStream(client, input, output);
            try {
                gateway.beginGeneration();
                try {
                    response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
                    stream.relay();
                } finally {
                    gateway.endGeneration();
                }
            } catch (AiStream.ClientClosed ignored) {
                // A failed downstream write closes the upstream exchange.
            } catch (AiFailure failure) {
                if (!stream.started()) {
                    response.setStatus(failure.status);
                    response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                    output.write(client.json().writeValueAsBytes(errorBody(failure)));
                } else {
                    try {
                        stream.error(failure);
                    } catch (AiStream.ClientClosed ignored) {
                        // The browser has already disconnected.
                    }
                }
            }
        };
    }

    private ChatInput input(HttpServletRequest request, UUID account) {
        if (account == null) throw new AiFailure(401, "authentication_required", "Sign in to continue.", null);
        return ChatInput.read(request, client.json(), settings);
    }

    @ExceptionHandler(AiFailure.class)
    ResponseEntity<GatewayError> error(AiFailure failure) {
        return ResponseEntity.status(failure.status).header("Cache-Control", "no-store").body(errorBody(failure));
    }

    @ExceptionHandler(TaskRejectedException.class)
    ResponseEntity<GatewayError> busy() {
        return error(AiFailure.upstream(429, "", null));
    }

    private GatewayError errorBody(AiFailure failure) {
        return new GatewayError(failure.code, failure.getMessage(), failure.requestId);
    }

    record GatewayError(String code, String message, String request_id) {}
    record GatewayStatus(AiGateway.Status status, String defaultProvider, String defaultModel) {}
}
