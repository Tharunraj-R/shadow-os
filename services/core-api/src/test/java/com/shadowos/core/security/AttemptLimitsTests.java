package com.shadowos.core.security;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

class AttemptLimitsTests {
    @Test
    void boundsLoginAndRegistrationIndependently() {
        var limits = new AttemptLimits();
        for (int attempt = 0; attempt < 10; attempt++) limits.check(false);
        assertThatThrownBy(() -> limits.check(false)).isInstanceOfSatisfying(
                ResponseStatusException.class, error -> org.assertj.core.api.Assertions.assertThat(error.getStatusCode().value()).isEqualTo(429));
        for (int attempt = 0; attempt < 5; attempt++) limits.check(true);
        assertThatThrownBy(() -> limits.check(true)).isInstanceOfSatisfying(
                ResponseStatusException.class, error -> org.assertj.core.api.Assertions.assertThat(error.getStatusCode().value()).isEqualTo(429));
    }
}
