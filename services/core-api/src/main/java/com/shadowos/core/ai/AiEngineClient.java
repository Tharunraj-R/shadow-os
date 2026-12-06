package com.shadowos.core.ai;

import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.io.InputStream;
import java.net.ProxySelector;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@Component
@EnableConfigurationProperties(AiProperties.class)
final class AiEngineClient {
    private static final Duration DISCOVERY_TIMEOUT = Duration.ofSeconds(5);
    private static final Duration HEALTH_TIMEOUT = Duration.ofSeconds(1);
    private static final int MAX_JSON = 2 * 1024 * 1024;
    private final AiProperties settings;
    private final JsonMapper json;
    private final HttpClient http;
    private final ScheduledThreadPoolExecutor deadlines = new ScheduledThreadPoolExecutor(
            1, Thread.ofPlatform().daemon().name("ai-deadline").factory());

    @Autowired
    AiEngineClient(AiProperties settings, JsonMapper json) {
        this(settings, json, HttpClient.newBuilder().connectTimeout(settings.connectTimeout())
                .proxy(ProxySelector.of(null)).followRedirects(HttpClient.Redirect.NEVER)
                .version(HttpClient.Version.HTTP_1_1).build());
    }

    AiEngineClient(AiProperties settings, JsonMapper json, HttpClient http) {
        this.settings = settings;
        this.json = json.rebuild().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS,
                DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY).build();
        this.http = http;
        deadlines.setRemoveOnCancelPolicy(true);
    }

    JsonMapper json() {
        return json;
    }

    enum Route {
        HEALTH("health"), STATUS("system/status"), PROVIDERS("providers"),
        MODELS("models?include_eligibility=true"), CHAT("chat"), STREAM("chat/stream");

        final String path;

        Route(String path) { this.path = path; }
    }

    JsonNode json(Route route, ChatInput input) {
        try {
            return exchange(route, input, (body, id, deadline) -> readJson(body, id));
        } catch (AiStream.ClientClosed ex) {
            throw new IllegalStateException("Unexpected JSON response handler failure.");
        }
    }

    <T> T exchange(Route route, ChatInput input, ResponseReader<T> reader) throws AiStream.ClientClosed {
        Duration timeout = input != null ? settings.requestTimeout()
                : route == Route.HEALTH ? HEALTH_TIMEOUT : DISCOVERY_TIMEOUT;
        boolean streaming = route == Route.STREAM;
        var request = HttpRequest.newBuilder(settings.baseUrl().resolve("/api/v1/" + route.path))
                .timeout(timeout).header("Accept", streaming ? "text/event-stream" : "application/json");
        if (input != null) {
            byte[] payload = json.writeValueAsBytes(input);
            if (payload.length > ChatInput.BODY_LIMIT) throw ChatInput.oversized();
            request.header("Authorization", "Bearer " + settings.serviceToken())
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofByteArray(payload));
        }
        long end = System.nanoTime() + timeout.toNanos();
        String id = null;
        var expired = new AtomicBoolean();
        try {
            var response = http.send(request.build(), HttpResponse.BodyHandlers.ofInputStream());
            try (var body = response.body()) {
                id = response.headers().firstValue("X-Request-ID").filter(AiEngineClient::validId).orElse(null);
                long remaining = end - System.nanoTime();
                if (remaining <= 0) throw AiFailure.upstream(504, "", id);
                var timer = deadlines.schedule(() -> {
                    expired.set(true);
                    close(body);
                }, remaining, TimeUnit.NANOSECONDS);
                try {
                    String media = response.headers().firstValue("Content-Type").orElse("").split(";", 2)[0].strip();
                    if (response.statusCode() != 200) {
                        String code = media.equalsIgnoreCase("application/json")
                                ? readJson(body, id).path("code").asString("") : "";
                        throw AiFailure.upstream(response.statusCode(), code, id);
                    }
                    if (!media.equalsIgnoreCase(streaming ? "text/event-stream" : "application/json")) {
                        throw AiFailure.protocol(id);
                    }
                    T result = reader.read(body, id, end);
                    if (!streaming && end - System.nanoTime() <= 0) throw AiFailure.upstream(504, "", id);
                    return result;
                } finally {
                    timer.cancel(false);
                }
            }
        } catch (HttpTimeoutException ex) {
            throw AiFailure.upstream(504, "", id);
        } catch (IOException ex) {
            if (expired.get()) throw AiFailure.upstream(504, "", id);
            throw id == null ? AiFailure.upstream(503, "", null) : AiFailure.protocol(id);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw AiFailure.upstream(503, "", id);
        }
    }

    JsonNode readJson(InputStream body, String id) throws IOException {
        byte[] bytes = body.readNBytes(MAX_JSON + 1);
        if (bytes.length > MAX_JSON) throw AiFailure.protocol(id);
        try {
            JsonNode object = json.readTree(bytes);
            if (object == null || !object.isObject()) throw AiFailure.protocol(id);
            return object;
        } catch (JacksonException ex) {
            throw AiFailure.protocol(id);
        }
    }

    static boolean validId(String id) {
        return id != null && id.matches("[a-f0-9]{32}");
    }

    private static void close(InputStream body) {
        try {
            body.close();
        } catch (IOException ignored) {
            // The connection is already closing.
        }
    }

    @PreDestroy
    void shutdown() {
        deadlines.shutdownNow();
        http.shutdownNow();
    }

    interface ResponseReader<T> {
        T read(InputStream body, String requestId, long deadlineNanos) throws IOException, AiStream.ClientClosed;
    }
}
