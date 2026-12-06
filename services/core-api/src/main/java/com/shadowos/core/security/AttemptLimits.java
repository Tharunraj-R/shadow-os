package com.shadowos.core.security;

import java.time.Duration;
import java.util.ArrayDeque;
import java.util.Deque;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

@Component
class AttemptLimits {
    private final Window login = new Window(10, Duration.ofMinutes(1));
    private final Window register = new Window(5, Duration.ofMinutes(10));

    void check(boolean registration) {
        (registration ? register : login).check();
    }

    // The loopback listener uses one bounded limit per operation and ignores forwarding headers.
    private static final class Window {
        private final int limit;
        private final long duration;
        private final Deque<Long> attempts = new ArrayDeque<>();

        Window(int limit, Duration duration) {
            this.limit = limit;
            this.duration = duration.toNanos();
        }

        synchronized void check() {
            long now = System.nanoTime();
            while (!attempts.isEmpty() && now - attempts.getFirst() >= duration) {
                attempts.removeFirst();
            }
            if (attempts.size() >= limit) {
                throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Too many attempts. Try again later.");
            }
            attempts.addLast(now);
        }
    }
}
