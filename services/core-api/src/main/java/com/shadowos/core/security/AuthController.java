package com.shadowos.core.security;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Validator;
import jakarta.validation.constraints.Email;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.security.web.csrf.HttpSessionCsrfTokenRepository;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1")
class AuthController {
    private static final Logger LOG = LoggerFactory.getLogger(AuthController.class);
    private final Optional<Accounts> accounts;
    private final PasswordEncoder passwords;
    private final AttemptLimits limits;
    private final HttpSessionSecurityContextRepository contexts;
    private final HttpSessionCsrfTokenRepository csrfTokens;
    private final Validator validator;
    private final String dummyHash;

    AuthController(Optional<Accounts> accounts, PasswordEncoder passwords, AttemptLimits limits,
            HttpSessionSecurityContextRepository contexts, HttpSessionCsrfTokenRepository csrfTokens, Validator validator) {
        this.accounts = accounts;
        this.passwords = passwords;
        this.limits = limits;
        this.contexts = contexts;
        this.csrfTokens = csrfTokens;
        this.validator = validator;
        this.dummyHash = passwords.encode(UUID.randomUUID().toString());
    }

    @GetMapping("/auth/csrf")
    CsrfView csrf(CsrfToken token) {
        return new CsrfView(token.getHeaderName(), token.getToken());
    }

    @PostMapping(path = "/auth/register", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    Accounts.ProfileView register(@RequestBody JsonNode body) {
        Accounts store = store();
        limits.check(true);
        Credentials credentials = credentials(body, true);
        UUID id = store.register(credentials.email(), passwords.encode(credentials.password())).orElseThrow(
                () -> new ResponseStatusException(HttpStatus.CONFLICT, "Registration could not be completed."));
        return me(id);
    }

    @PostMapping(path = "/auth/login", consumes = MediaType.APPLICATION_JSON_VALUE)
    Accounts.ProfileView login(@RequestBody JsonNode body, HttpServletRequest request, HttpServletResponse response) {
        Accounts store = store();
        limits.check(false);
        Credentials credentials = credentials(body, false);
        var account = store.byEmail(credentials.email());
        boolean matches = passwords.matches(credentials.password(), account.map(Accounts.Account::passwordHash).orElse(dummyHash));
        var profile = matches ? account.filter(Accounts.Account::active).flatMap(user -> store.profile(user.id()))
                : Optional.<Accounts.ProfileView>empty();
        if (profile.isEmpty()) {
            store.audit(null, "LOGIN_FAILED");
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid credentials.");
        }

        var session = request.getSession();
        request.changeSessionId();
        session.setAttribute(SecurityConfiguration.SESSION_STARTED, System.currentTimeMillis());
        csrfTokens.saveToken(null, request, response);
        store.audit(profile.get().id(), "LOGIN_SUCCEEDED");
        var context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(SecurityConfiguration.authentication(profile.get()));
        SecurityContextHolder.setContext(context);
        contexts.saveContext(context, request, response);
        return profile.get();
    }

    @PostMapping("/auth/logout")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void logout(@AuthenticationPrincipal UUID id, HttpServletRequest request) {
        try {
            store().audit(id, "LOGGED_OUT");
        } catch (DataAccessException exception) {
            LOG.warn("Could not record logout ({})", exception.getClass().getSimpleName());
        } finally {
            SecurityContextHolder.clearContext();
            var session = request.getSession(false);
            if (session != null) session.invalidate();
        }
    }

    @GetMapping("/auth/me")
    Accounts.ProfileView me(@AuthenticationPrincipal UUID id) {
        return store().profile(id).orElseThrow(
                () -> new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Sign in to continue."));
    }

    @GetMapping("/security/permissions")
    PermissionView permissions(@AuthenticationPrincipal UUID id) {
        return new PermissionView(me(id).permissions(), store().capabilities());
    }

    @GetMapping("/security/sessions")
    SessionView sessions(HttpServletRequest request) {
        var session = request.getSession(false);
        var started = Instant.ofEpochMilli((Long) session.getAttribute(SecurityConfiguration.SESSION_STARTED));
        return new SessionView(started, started.plus(SecurityConfiguration.MAX_SESSION_AGE), session.getMaxInactiveInterval());
    }

    @GetMapping("/security/audit-logs")
    java.util.List<Accounts.AuditEvent> auditLogs() {
        return store().audits();
    }

    @PostMapping(path = "/security/legacy-tasks/{task}/claim", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void claim(@AuthenticationPrincipal UUID actor, @PathVariable UUID task, @RequestBody JsonNode body) {
        if (!body.isObject() || body.size() != 1 || !body.path("recipientId").isTextual()) throw invalid();
        UUID recipient;
        try {
            String value = body.path("recipientId").asText();
            recipient = UUID.fromString(value);
            if (!recipient.toString().equalsIgnoreCase(value)) throw invalid();
        } catch (IllegalArgumentException exception) {
            throw invalid();
        }
        if (!store().claim(actor, task, recipient)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Claimable task or active recipient was not found.");
        }
    }

    private Accounts store() {
        return accounts.orElseThrow(() -> new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "PostgreSQL is not configured."));
    }

    private Credentials credentials(JsonNode body, boolean registration) {
        if (!body.isObject() || body.size() != 2 || !body.path("email").isTextual() || !body.path("password").isTextual()) {
            throw invalid();
        }
        String email = body.path("email").asText().strip().toLowerCase(Locale.ROOT);
        String password = body.path("password").asText();
        var credentials = new Credentials(email, password);
        if (email.isBlank() || email.length() > 254 || email.chars().anyMatch(c -> c < 33 || c > 126)
                || !validator.validate(credentials).isEmpty()
                || password.isBlank() || password.indexOf(0) >= 0 || password.length() > 72
                || password.getBytes(StandardCharsets.UTF_8).length > 72
                || (registration && password.codePointCount(0, password.length()) < 15)) {
            throw invalid();
        }
        return credentials;
    }

    private static ResponseStatusException invalid() {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST,
                "Check the request fields. Registration requires a password of at least 15 characters and at most 72 UTF-8 bytes.");
    }

    private record Credentials(@Email String email, String password) {}
    record CsrfView(String headerName, String token) {}
    record SessionView(Instant authenticatedAt, Instant absoluteExpiresAt, int idleTimeoutSeconds) {}
    record PermissionView(java.util.List<String> granted, java.util.List<Accounts.Capability> futureCapabilities) {}
}
