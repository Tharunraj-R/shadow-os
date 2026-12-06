package com.shadowos.core.ai;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

final class AiStream {
    private static final int MAX_EVENT = 256 * 1024;
    private static final int MAX_STREAM = 8 * 1024 * 1024;
    private final AiEngineClient client;
    private final ChatInput input;
    private final OutputStream output;
    private boolean started;

    AiStream(AiEngineClient client, ChatInput input, OutputStream output) {
        this.client = client;
        this.input = input;
        this.output = output;
    }

    boolean started() { return started; }

    void relay() throws ClientClosed {
        client.exchange(AiEngineClient.Route.STREAM, input, (body, id, deadline) -> {
            forward(new BufferedInputStream(body), id, deadline);
            return null;
        });
    }

    void forward(InputStream body, String id, long deadline) throws IOException, ClientClosed {
        int total = 0;
        while (total < MAX_STREAM) {
            byte[] event = line(body, 32, id);
            byte[] data = line(body, MAX_EVENT - event.length, id);
            byte[] separator = line(body, 1, id);
            total += event.length + data.length + separator.length + 3;
            if (total > MAX_STREAM || separator.length != 0) throw AiFailure.protocol(id);
            String name = new String(event, StandardCharsets.US_ASCII);
            JsonNode source;
            try {
                if (!new String(data, 0, Math.min(data.length, 6), StandardCharsets.US_ASCII).equals("data: ")) {
                    throw AiFailure.protocol(id);
                }
                source = client.json().readTree(java.util.Arrays.copyOfRange(data, 6, data.length));
            } catch (JacksonException ex) {
                throw AiFailure.protocol(id);
            }
            var payload = ChatOutput.identity(client.json(), source, input, id);
            if (deadline - System.nanoTime() <= 0) throw AiFailure.upstream(504, "", id);
            if (!started && !name.equals("event: start") && !name.equals("event: error")) {
                throw AiFailure.protocol(id);
            }
            switch (name) {
                case "event: start" -> {
                    if (started) throw AiFailure.protocol(id);
                    started = true;
                    send("start", payload);
                }
                case "event: delta" -> {
                    if (!source.path("delta").isTextual()) throw AiFailure.protocol(id);
                    send("delta", payload.put("delta", source.path("delta").asString()));
                }
                case "event: done" -> {
                    ChatOutput.completion(source, payload, id);
                    send("done", payload);
                    return;
                }
                case "event: error" -> {
                    if (!"failed".equals(source.path("status").asString("")) || !source.path("code").isTextual()) {
                        throw AiFailure.protocol(id);
                    }
                    String code = source.path("code").asString();
                    int status = switch (code) {
                        case "generation_timeout", "discovery_timeout" -> 504;
                        case "provider_unavailable" -> 503;
                        default -> 502;
                    };
                    if (!started) throw AiFailure.upstream(status, code, id);
                    error(AiFailure.upstream(status, code, id));
                    return;
                }
                default -> throw AiFailure.protocol(id);
            }
        }
        throw AiFailure.protocol(id);
    }

    private byte[] line(InputStream body, int limit, String id) throws IOException {
        var line = new ByteArrayOutputStream();
        int value;
        while ((value = body.read()) != '\n') {
            if (value == -1) throw new IOException("Incomplete AI event.");
            if (line.size() >= limit) throw AiFailure.protocol(id);
            line.write(value);
        }
        byte[] bytes = line.toByteArray();
        return bytes.length > 0 && bytes[bytes.length - 1] == '\r'
                ? java.util.Arrays.copyOf(bytes, bytes.length - 1) : bytes;
    }

    void error(AiFailure failure) throws ClientClosed {
        send("error", client.json().createObjectNode().put("request_id", failure.requestId)
                .put("provider", input.provider()).put("model", input.model())
                .put("status", "failed").put("code", failure.code).put("message", failure.getMessage()));
    }

    private void send(String event, ObjectNode data) throws ClientClosed {
        try {
            output.write(("event: " + event + "\ndata: ").getBytes(StandardCharsets.US_ASCII));
            output.write(client.json().writeValueAsBytes(data));
            output.write('\n');
            output.write('\n');
            output.flush();
        } catch (IOException ex) {
            throw new ClientClosed();
        }
    }

    static final class ClientClosed extends Exception {}
}
