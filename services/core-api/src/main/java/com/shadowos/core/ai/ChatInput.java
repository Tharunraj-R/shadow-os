package com.shadowos.core.ai;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

record ChatInput(String provider, String model, List<Message> messages, ObjectNode options) {
    static final int BODY_LIMIT = 65_536;

    record Message(String role, String content) {}

    static ChatInput read(HttpServletRequest request, JsonMapper json, AiProperties settings) {
        if (request.getQueryString() != null) throw AiFailure.invalid();
        try {
            if (request.getContentLengthLong() > BODY_LIMIT) throw oversized();
            byte[] body = request.getInputStream().readNBytes(BODY_LIMIT + 1);
            if (body.length > BODY_LIMIT) throw oversized();
            JsonNode root = json.readTree(StandardCharsets.UTF_8.newDecoder()
                    .decode(java.nio.ByteBuffer.wrap(body)).toString());
            fields(root, "provider", "model", "messages", "options");
            String provider = root.has("provider") ? string(root.path("provider")) : settings.defaultProvider();
            if (!"ollama".equals(provider)) {
                throw new AiFailure(422, "unsupported_provider", "Only the local Ollama provider is supported.", null);
            }
            String model = root.has("model") ? string(root.path("model")) : settings.defaultModel();
            if (!AiProperties.modelName(model)) throw AiFailure.invalid();
            return new ChatInput(provider, model, messages(root.path("messages")), options(root, json));
        } catch (IOException | JacksonException ex) {
            throw AiFailure.invalid();
        }
    }

    private static List<Message> messages(JsonNode input) {
        if (!input.isArray() || input.isEmpty() || input.size() > 32) throw AiFailure.invalid();
        var messages = new ArrayList<Message>();
        int bytes = 0;
        for (JsonNode item : input) {
            fields(item, "role", "content");
            String role = string(item.path("role"));
            String content = string(item.path("content"));
            if ((!role.equals("user") && !role.equals("assistant")) || content.isBlank()
                    || content.codePointCount(0, content.length()) > 4096
                    || !StandardCharsets.UTF_8.newEncoder().canEncode(content)) throw AiFailure.invalid();
            bytes += content.getBytes(StandardCharsets.UTF_8).length;
            if (bytes > 16_384) throw AiFailure.invalid();
            messages.add(new Message(role, content));
        }
        if (!messages.getLast().role().equals("user")) throw AiFailure.invalid();
        return List.copyOf(messages);
    }

    private static ObjectNode options(JsonNode root, JsonMapper json) {
        var result = json.createObjectNode();
        if (!root.has("options")) return result;
        JsonNode input = root.path("options");
        fields(input, "temperature", "context_window", "max_tokens");
        range(input, result, "temperature", 0, 2, false);
        range(input, result, "context_window", 256, 4096, true);
        range(input, result, "max_tokens", 1, 1024, true);
        return result;
    }

    private static void range(JsonNode input, ObjectNode output, String key, int min, int max, boolean integer) {
        JsonNode value = input.path(key);
        if (value.isMissingNode() || value.isNull()) return;
        double number = value.asDouble();
        if (!value.isNumber() || (integer && !value.isIntegralNumber())
                || !Double.isFinite(number) || number < min || number > max) throw AiFailure.invalid();
        output.set(key, value);
    }

    private static void fields(JsonNode object, String... keys) {
        if (object == null || !object.isObject()) throw AiFailure.invalid();
        Set<String> allowed = Set.of(keys);
        if (!allowed.containsAll(object.propertyNames())) throw AiFailure.invalid();
    }

    private static String string(JsonNode value) {
        if (!value.isTextual()) throw AiFailure.invalid();
        return value.asString();
    }

    static AiFailure oversized() {
        return new AiFailure(413, "request_too_large", "AI chat requests are limited to 65536 bytes.", null);
    }
}
