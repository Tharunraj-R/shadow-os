package com.shadowos.core.ai;

import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Semaphore;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

@Service
public final class AiGateway {
    public enum Status { NOT_CONFIGURED, AVAILABLE, UNAVAILABLE, DEGRADED }

    private static final Set<String> PROVIDER_STATES = Set.of("available", "unavailable", "timeout",
            "invalid_response", "interrupted");
    private final AiProperties settings;
    private final AiEngineClient client;
    private final Semaphore generation = new Semaphore(1);
    private final Semaphore discovery = new Semaphore(4);
    private final ReentrantLock probe = new ReentrantLock();
    private volatile Health lastHealth = new Health(Status.UNAVAILABLE, System.nanoTime());

    AiGateway(AiProperties settings, AiEngineClient client) {
        this.settings = settings;
        this.client = client;
    }

    public Status status() {
        if (!settings.enabled()) return Status.NOT_CONFIGURED;
        Health cached = lastHealth;
        if (cached.validUntil() - System.nanoTime() > 0 || !probe.tryLock()) return cached.status();
        try {
            if (lastHealth.validUntil() - System.nanoTime() <= 0) {
                lastHealth = new Health(probeStatus(), System.nanoTime() + Duration.ofSeconds(5).toNanos());
            }
            return lastHealth.status();
        } finally {
            probe.unlock();
        }
    }

    private Status probeStatus() {
        try {
            if (!"ok".equals(client.json(AiEngineClient.Route.HEALTH, null).path("status").asString(""))) {
                return Status.UNAVAILABLE;
            }
        } catch (AiFailure failure) {
            return Status.UNAVAILABLE;
        }
        try {
            return "operational".equals(client.json(AiEngineClient.Route.STATUS, null).path("status").asString(""))
                    ? Status.AVAILABLE : Status.DEGRADED;
        } catch (AiFailure failure) {
            return Status.DEGRADED;
        }
    }

    Providers providers() {
        return discover(() -> new Providers(List.of(localProvider(client.json(AiEngineClient.Route.PROVIDERS, null)))));
    }

    Models models() {
        return discover(() -> {
            JsonNode upstream = client.json(AiEngineClient.Route.MODELS, null);
            Provider provider = localProvider(upstream);
            JsonNode models = upstream.path("models");
            if (!models.isArray()) throw AiFailure.protocol(null);
            var installed = new java.util.ArrayList<Model>();
            for (JsonNode model : models) {
                if (!"ollama".equals(model.path("provider").asString(""))) continue;
                String name = model.path("name").asString("");
                if (AiProperties.modelName(name)) {
                    JsonNode allowed = model.path("generation_allowed");
                    installed.add(new Model("ollama", name, true, allowed.isBoolean() && allowed.asBoolean()));
                }
            }
            return new Models(List.of(provider), List.copyOf(installed));
        });
    }

    private Provider localProvider(JsonNode upstream) {
        JsonNode providers = upstream.path("providers");
        if (providers.isArray()) {
            for (JsonNode provider : providers) {
                String state = provider.path("status").asString("");
                if ("ollama".equals(provider.path("name").asString("")) && PROVIDER_STATES.contains(state)) {
                    return new Provider("ollama", state);
                }
            }
        }
        throw AiFailure.protocol(null);
    }

    private <T> T discover(Supplier<T> operation) {
        requireEnabled();
        acquire(discovery);
        try {
            return operation.get();
        } finally {
            discovery.release();
        }
    }

    ObjectNode chat(ChatInput request) {
        beginGeneration();
        try {
            return client.exchange(AiEngineClient.Route.CHAT, request, (body, id, deadline) -> {
                JsonNode source = client.readJson(body, id);
                ObjectNode result = ChatOutput.identity(client.json(), source, request, id);
                ChatOutput.completion(source, result, id);
                JsonNode message = source.path("message");
                if (!"assistant".equals(message.path("role").asString("")) || !message.path("content").isTextual()) {
                    throw AiFailure.protocol(id);
                }
                result.putObject("message").put("role", "assistant").set("content", message.path("content"));
                return result;
            });
        } catch (AiStream.ClientClosed ex) {
            throw new IllegalStateException("Unexpected JSON response handler failure.");
        } finally {
            endGeneration();
        }
    }

    void beginGeneration() {
        requireEnabled();
        acquire(generation);
    }

    void endGeneration() {
        generation.release();
    }

    private void requireEnabled() {
        if (!settings.enabled()) throw new AiFailure(503, "ai_not_configured", "The AI gateway is disabled.", null);
    }

    private void acquire(Semaphore permits) {
        if (!permits.tryAcquire()) throw AiFailure.upstream(429, "", null);
    }

    record Provider(String name, String status) {}
    record Model(String provider, String name, boolean installed, boolean generation_allowed) {}
    record Providers(List<Provider> providers) {}
    record Models(List<Provider> providers, List<Model> models) {}
    private record Health(Status status, long validUntil) {}
}
