package com.shadowos.core.ai;

import java.util.UUID;

final class AiFailure extends RuntimeException {
    final int status;
    final String code;
    final String requestId;

    AiFailure(int status, String code, String message, String requestId) {
        super(message);
        this.status = status;
        this.code = code;
        this.requestId = requestId == null ? UUID.randomUUID().toString() : requestId;
    }

    static AiFailure invalid() {
        return new AiFailure(422, "invalid_request", "Invalid AI chat request.", null);
    }

    static AiFailure protocol(String id) {
        return new AiFailure(502, "invalid_upstream_response", "The AI Engine response was invalid or incomplete.", id);
    }

    static AiFailure upstream(int status, String code, String id) {
        return switch (status) {
            case 422 -> switch (code) {
                case "model_disallowed" -> new AiFailure(422, code, "The model is not enabled for generation.", id);
                case "model_not_installed" -> new AiFailure(422, code, "The model is not installed.", id);
                default -> new AiFailure(422, "invalid_request", "The request exceeds AI Engine limits or is invalid.", id);
            };
            case 429 -> new AiFailure(429, "capacity_occupied", "AI generation capacity is occupied.", id);
            case 503 -> new AiFailure(503, "ai_unavailable", "The AI Engine or local provider is unavailable.", id);
            case 504 -> new AiFailure(504, "generation_timeout", "The AI request timed out.", id);
            default -> switch (code) {
                case "generation_interrupted" -> new AiFailure(502, code, "AI generation ended early.", id);
                case "invalid_upstream_response" -> protocol(id);
                default -> new AiFailure(502, "upstream_failure", "The AI Engine could not complete the request.", id);
            };
        };
    }
}
