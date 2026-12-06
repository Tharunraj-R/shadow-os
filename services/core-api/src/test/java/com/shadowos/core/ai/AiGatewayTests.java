package com.shadowos.core.ai;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockHttpServletRequest;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class AiGatewayTests {
    private static final String ID = "a".repeat(32);
    private static final String MESSAGES = "\"messages\":[{\"role\":\"user\",\"content\":\"Hello\"}]";
    private final AiProperties settings = settings("http://127.0.0.1:8000");
    private final AiEngineClient client = new AiEngineClient(settings, JsonMapper.builder()
            .enable(tools.jackson.databind.DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY).build());

    @AfterEach
    void stopClient() {
        client.shutdown();
    }

    @ParameterizedTest
    @ValueSource(strings = {"http://localhost:8000", "https://127.0.0.1:8000",
            "http://127.0.0.1:8080", "http://127.0.0.1:8000/other", "http://127.0.0.1:8000/?x=y",
            "http://user@127.0.0.1:8000", "http://192.0.2.1:8000"})
    void rejectsUnsafeDestinations(String destination) {
        assertThatThrownBy(() -> settings(destination)).isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest
    @ValueSource(strings = {"\"provider\":\"openai\"", "\"provider_url\":\"http://example.invalid\"",
            "\"model\":\"http://example.invalid\"", "\"accountId\":\"other\"", "\"options\":{\"max_tokens\":1025}",
            "\"options\":{\"temperature\":\"1\"}", "\"options\":{\"system_prompt\":\"override\"}",
            "\"approval_reference\":\"approved\"", "\"provider\":\"ollama\",\"provider\":\"ollama\""})
    void rejectsInputThatCouldChangeRoutingOrLimits(String field) {
        assertThatThrownBy(() -> chat("{" + MESSAGES + "," + field + "}")).isInstanceOf(AiFailure.class);
    }

    @Test
    void rejectsOversizedBodyAndTrailingJson() {
        assertThatThrownBy(() -> chat(" ".repeat(65_537)))
                .isInstanceOfSatisfying(AiFailure.class, failure -> assertThat(failure.status).isEqualTo(413));
        assertThatThrownBy(() -> chat("{" + MESSAGES + "} {}")).isInstanceOf(AiFailure.class);
    }

    @Test
    void relaysValidatedStreamAndOmitsUnexpectedMetadata() throws Exception {
        var output = new ByteArrayOutputStream();
        var stream = new AiStream(client, chat("{" + MESSAGES + "}"), output);
        String events = event("start", ",\"internal\":\"hidden\"") + event("delta", ",\"delta\":\"Hello\"")
                + event("done", ",\"status\":\"completed\",\"finish_reason\":\"stop\",\"usage\":null,"
                + "\"generation_duration_ms\":12");
        stream.forward(bytes(events), ID, deadline());
        assertThat(output.toString(StandardCharsets.UTF_8)).contains("event: start", "event: delta", "event: done", ID)
                .doesNotContain("hidden");
    }

    @Test
    void rejectsTruncatedAndUnrecognizedEventsWithoutMarkingComplete() {
        var output = new ByteArrayOutputStream();
        var stream = new AiStream(client, chat("{" + MESSAGES + "}"), output);
        assertThatThrownBy(() -> stream.forward(bytes(event("start", "")), ID, deadline()))
                .isInstanceOf(IOException.class);
        assertThatThrownBy(() -> stream.forward(bytes(event("unknown", "")), ID, deadline()))
                .isInstanceOf(AiFailure.class);
        assertThat(output.toString(StandardCharsets.UTF_8)).contains("event: start").doesNotContain("event: done");
    }

    private ChatInput chat(String body) {
        var request = new MockHttpServletRequest();
        request.setContent(body.getBytes(StandardCharsets.UTF_8));
        return ChatInput.read(request, client.json(), settings);
    }

    private static AiProperties settings(String url) {
        return new AiProperties(false, URI.create(url), null, Duration.ofSeconds(3),
                Duration.ofSeconds(220), "ollama", "qwen2.5:0.5b");
    }

    private static long deadline() {
        return System.nanoTime() + Duration.ofSeconds(5).toNanos();
    }

    private static ByteArrayInputStream bytes(String text) {
        return new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8));
    }

    private static String event(String name, String fields) {
        return "event: " + name + "\ndata: {\"request_id\":\"" + ID + "\",\"provider\":\"ollama\","
                + "\"model\":\"qwen2.5:0.5b\"" + fields + "}\n\n";
    }
}
