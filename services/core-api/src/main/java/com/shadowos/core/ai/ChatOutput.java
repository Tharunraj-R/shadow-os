package com.shadowos.core.ai;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

final class ChatOutput {
    private ChatOutput() {}

    static ObjectNode identity(JsonMapper json, JsonNode source, ChatInput input, String id) {
        if (!AiEngineClient.validId(id) || source == null || !source.isObject()
                || !id.equals(source.path("request_id").asString(""))
                || !input.provider().equals(source.path("provider").asString(""))
                || !input.model().equals(source.path("model").asString(""))) throw AiFailure.protocol(id);
        return json.createObjectNode().put("request_id", id)
                .put("provider", input.provider()).put("model", input.model());
    }

    static void completion(JsonNode source, ObjectNode target, String id) {
        JsonNode reason = source.path("finish_reason");
        JsonNode duration = source.path("generation_duration_ms");
        double ms = duration.asDouble();
        if (!"completed".equals(source.path("status").asString(""))
                || !(reason.isNull() || (reason.isTextual() && reason.asString().matches("[A-Za-z0-9_-]{1,64}")))
                || !duration.isNumber() || !Double.isFinite(ms) || ms < 0) throw AiFailure.protocol(id);
        target.put("status", "completed");
        target.set("finish_reason", reason);
        target.set("generation_duration_ms", duration);
        JsonNode usage = source.path("usage");
        if (usage.isNull()) {
            target.putNull("usage");
        } else if (usage.isObject()) {
            var safe = target.putObject("usage");
            for (String field : java.util.List.of("prompt_tokens", "completion_tokens")) {
                JsonNode count = usage.path(field);
                if (!(count.isNull() || (count.isIntegralNumber() && count.canConvertToLong()
                        && count.asLong() >= 0))) throw AiFailure.protocol(id);
                safe.set(field, count);
            }
        } else {
            throw AiFailure.protocol(id);
        }
    }
}
