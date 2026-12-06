package com.shadowos.core.ai;

import java.net.URI;
import java.time.Duration;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties("shadow.ai")
record AiProperties(boolean enabled, URI baseUrl, String serviceToken, Duration connectTimeout,
                    Duration requestTimeout, String defaultProvider, String defaultModel) {
    private static final String MODEL_PART = "[A-Za-z0-9][A-Za-z0-9._-]*";
    private static final Pattern MODEL = Pattern.compile(
            "(?:" + MODEL_PART + "/)?" + MODEL_PART + "(?::" + MODEL_PART + ")?");

    AiProperties {
        if (!Set.of("http://127.0.0.1:8000", "http://127.0.0.1:8000/",
                "http://[::1]:8000", "http://[::1]:8000/").contains(baseUrl.toString())
                || !bounded(connectTimeout, Duration.ofSeconds(10))
                || !bounded(requestTimeout, Duration.ofSeconds(330))
                || !modelName(defaultModel) || !"ollama".equals(defaultProvider)) {
            throw new IllegalArgumentException("Invalid local AI gateway configuration.");
        }
        if (enabled && (serviceToken == null || !serviceToken.matches("[!-~]{1,1024}"))) {
            throw new IllegalArgumentException("A valid AI service token is required when the gateway is enabled.");
        }
    }

    static boolean modelName(String name) {
        return name.length() <= 128 && MODEL.matcher(name).matches();
    }

    private static boolean bounded(Duration duration, Duration max) {
        return duration.compareTo(Duration.ofMillis(1)) >= 0 && duration.compareTo(max) <= 0;
    }

    @Override
    public String toString() {
        return "AiProperties[enabled=" + enabled + "]";
    }
}
