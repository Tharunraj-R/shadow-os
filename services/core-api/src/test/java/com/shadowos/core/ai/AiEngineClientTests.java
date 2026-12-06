package com.shadowos.core.ai;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class AiEngineClientTests {
    private static final String ID = "b".repeat(32);
    private final String token = UUID.randomUUID().toString();
    private final HttpClient transport = mock(HttpClient.class);
    private final AiProperties settings = new AiProperties(true, URI.create("http://127.0.0.1:8000"), token,
            Duration.ofSeconds(3), Duration.ofSeconds(220), "ollama", "qwen2.5:0.5b");
    private final AiEngineClient client = new AiEngineClient(settings, JsonMapper.builder().build(), transport);
    private final AiGateway gateway = new AiGateway(settings, client);

    @AfterEach
    void stopClient() {
        client.shutdown();
    }

    @Test
    void scopesBearerToGenerationAndSanitizesCompletion() throws Exception {
        when(transport.send(any(HttpRequest.class), org.mockito.ArgumentMatchers.<HttpResponse.BodyHandler<InputStream>>any()))
                .thenAnswer(call -> {
                    HttpRequest request = call.getArgument(0);
                    assertThat(request.uri().toString()).isEqualTo("http://127.0.0.1:8000/api/v1/chat");
                    assertThat(request.method()).isEqualTo("POST");
                    assertThat(request.headers().firstValue("Authorization")).contains("Bearer " + token);
                    return response(200, """
                            {"request_id":"%s","provider":"ollama","model":"qwen2.5:0.5b",
                             "message":{"role":"assistant","content":"hello"},"status":"completed",
                             "finish_reason":"stop","usage":{"prompt_tokens":4,"completion_tokens":1},
                             "generation_duration_ms":20,"private":"hidden"}
                            """.formatted(ID));
                });
        var body = gateway.chat(input());
        assertThat(body.path("message").path("content").asString()).isEqualTo("hello");
        assertThat(body.path("request_id").asString()).isEqualTo(ID);
        assertThat(body.path("usage").path("prompt_tokens").asInt()).isEqualTo(4);
        assertThat(body.has("private")).isFalse();
    }

    @Test
    void discoversInstalledModelsWithoutBearerOrCloudDiscovery() throws Exception {
        when(transport.send(any(HttpRequest.class), org.mockito.ArgumentMatchers.<HttpResponse.BodyHandler<InputStream>>any()))
                .thenAnswer(call -> {
                    HttpRequest request = call.getArgument(0);
                    assertThat(request.uri().getRawQuery()).isEqualTo("include_eligibility=true");
                    assertThat(request.headers().firstValue("Authorization")).isEmpty();
                    return response(200, """
                            {"providers":[{"name":"ollama","status":"available"}],
                             "models":[{"provider":"ollama","name":"qwen2.5:0.5b","generation_allowed":true},
                                       {"provider":"ollama","name":"llama3.1:8b","generation_allowed":false}]}
                            """);
                });
        assertThat(gateway.models().models()).containsExactly(
                new AiGateway.Model("ollama", "qwen2.5:0.5b", true, true),
                new AiGateway.Model("ollama", "llama3.1:8b", true, false));
    }

    @Test
    void sanitizesErrorsAndReleasesCapacityAfterFailure() throws Exception {
        when(transport.send(any(HttpRequest.class), org.mockito.ArgumentMatchers.<HttpResponse.BodyHandler<InputStream>>any()))
                .thenAnswer(call -> response(422, "{\"code\":\"model_disallowed\",\"message\":\"private details\"}"));
        for (int attempt = 0; attempt < 2; attempt++) {
            assertThatThrownBy(() -> gateway.chat(input())).isInstanceOfSatisfying(AiFailure.class, failure -> {
                assertThat(failure.status).isEqualTo(422);
                assertThat(failure.code).isEqualTo("model_disallowed");
                assertThat(failure.getMessage()).doesNotContain("private details");
            });
        }
    }

    private ChatInput input() {
        return new ChatInput("ollama", "qwen2.5:0.5b",
                List.of(new ChatInput.Message("user", "hello")), client.json().createObjectNode());
    }

    @SuppressWarnings("unchecked")
    private HttpResponse<InputStream> response(int status, String body) throws IOException {
        HttpResponse<InputStream> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(status);
        when(response.headers()).thenReturn(HttpHeaders.of(
                Map.of("Content-Type", List.of("application/json"), "X-Request-ID", List.of(ID)), (name, value) -> true));
        when(response.body()).thenReturn(new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
        return response;
    }
}
