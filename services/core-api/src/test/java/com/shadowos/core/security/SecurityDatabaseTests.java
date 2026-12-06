package com.shadowos.core.security;

import java.time.Duration;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("database")
@EnabledIfEnvironmentVariable(named = "SHADOW_TEST_DB_URL", matches = "jdbc:postgresql://127\\.0\\.0\\.1:[0-9]+/shadow_os_phase5_test")
class SecurityDatabaseTests {
    private static final String API = "/api/v1";
    @Autowired MockMvc mvc;
    @Autowired JsonMapper json;
    @Autowired JdbcClient db;
    @Autowired DataSource dataSource;
    @Autowired PasswordEncoder passwords;
    @Autowired ApprovalRequests approvals;

    @DynamicPropertySource
    static void isolatedDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> System.getenv("SHADOW_TEST_DB_URL"));
        registry.add("spring.datasource.username", () -> System.getenv("SHADOW_TEST_DB_USERNAME"));
        registry.add("spring.datasource.password", () -> System.getenv().getOrDefault("SHADOW_TEST_DB_PASSWORD", ""));
    }

    @Test
    void registersNormalizesHashesAndRejectsDuplicatesAndRoleFields() throws Exception {
        String email = address();
        String password = UUID.randomUUID().toString();
        var browser = new MockHttpSession();
        postJson("/auth/register", browser, Map.of("email", email, "password", password, "role", "OWNER"))
                .andExpect(status().isBadRequest());
        postJson("/auth/register", browser, Map.of("email", " " + email.toUpperCase(Locale.ROOT) + " ", "password", password))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.email").value(email))
                .andExpect(jsonPath("$.roles[0]").value("USER")).andExpect(jsonPath("$.passwordHash").doesNotExist());
        postJson("/auth/register", browser, Map.of("email", email, "password", password))
                .andExpect(status().isConflict());
        String hash = db.sql("SELECT password_hash FROM users WHERE email = :email").param("email", email).query(String.class).single();
        assertThat(hash).isNotEqualTo(password);
        assertThat(passwords.matches(password, hash)).isTrue();
        mvc.perform(get(API + "/auth/me").session(browser)).andExpect(status().isUnauthorized());
    }

    @Test
    void rotatesSessionRejectsInvalidCredentialsAuditsAndLogsOut() throws Exception {
        var account = provision("ADMIN");
        var browser = new MockHttpSession();
        String oldId = browser.getId();
        String oldToken = token(browser);
        mvc.perform(post(API + "/auth/login").session(browser).contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(account.credentials()))).andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON));
        postJson("/auth/login", browser, Map.of("email", account.email(), "password", UUID.randomUUID().toString()))
                .andExpect(status().isUnauthorized()).andExpect(jsonPath("$.detail").value("Invalid credentials."));
        postJson("/auth/login", browser, account.credentials()).andExpect(status().isOk());
        assertThat(browser.getId()).isNotEqualTo(oldId);
        mvc.perform(get(API + "/auth/me").session(browser)).andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(account.id().toString()));
        mvc.perform(get(API + "/security/sessions").session(browser)).andExpect(status().isOk())
                .andExpect(jsonPath("$.absoluteExpiresAt").isString()).andExpect(jsonPath("$.id").doesNotExist());
        mvc.perform(get(API + "/security/audit-logs").session(browser)).andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.event == 'LOGIN_SUCCEEDED' && @.actorId == '" + account.id() + "')]").isNotEmpty());
        mvc.perform(post(API + "/auth/logout").session(browser).header("X-CSRF-TOKEN", oldToken))
                .andExpect(status().isForbidden());
        mvc.perform(post(API + "/auth/logout").session(browser).header("X-CSRF-TOKEN", token(browser)))
                .andExpect(status().isNoContent());
        assertThat(browser.isInvalid()).isTrue();
        assertThat(db.sql("SELECT count(*) FROM security_audit_logs WHERE actor_id = :id AND event = 'LOGGED_OUT'")
                .param("id", account.id()).query(Long.class).single()).isEqualTo(1L);
    }

    @Test
    void expiresSessionsAndRejectsDisabledAccounts() throws Exception {
        var account = provision("USER");
        var browser = signIn(account);
        browser.setAttribute("shadow.session.started", System.currentTimeMillis() - Duration.ofHours(9).toMillis());
        mvc.perform(get(API + "/auth/me").session(browser)).andExpect(status().isUnauthorized());
        assertThat(browser.isInvalid()).isTrue();
        db.sql("UPDATE users SET status = 'DISABLED', updated_at = CURRENT_TIMESTAMP WHERE id = :id")
                .param("id", account.id()).update();
        postJson("/auth/login", new MockHttpSession(), account.credentials()).andExpect(status().isUnauthorized());
    }

    @Test
    void isolatesTasksActivityAndImportIdentifiersAndRejectsUnauthorizedAccess() throws Exception {
        var first = signIn(provision("USER"));
        var second = signIn(provision("USER"));
        String title = UUID.randomUUID().toString();
        String location = postJson("/tasks", first, Map.of("title", title)).andExpect(status().isCreated())
                .andReturn().getResponse().getHeader("Location");
        mvc.perform(get(location)).andExpect(status().isUnauthorized());
        mvc.perform(get(location).session(second)).andExpect(status().isNotFound());
        mvc.perform(write(patch(location), second, Map.of("completed", true))).andExpect(status().isNotFound());
        mvc.perform(delete(location).session(second).header("X-CSRF-TOKEN", token(second))).andExpect(status().isNotFound());
        mvc.perform(get(API + "/activity").session(second)).andExpect(status().isOk())
                .andExpect(jsonPath("$.items").isEmpty());
        mvc.perform(get(API + "/security/audit-logs").session(first)).andExpect(status().isForbidden());
        mvc.perform(get(API + "/security/sessions").session(first)).andExpect(status().isOk());
        var entry = Map.of("sourceId", UUID.randomUUID(), "title", title, "completed", false);
        postJson("/tasks/import", first, Map.of("tasks", java.util.List.of(entry)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.imported").value(1));
        postJson("/tasks/import", second, Map.of("tasks", java.util.List.of(entry)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.imported").value(1));
        var anonymous = new MockHttpSession();
        mvc.perform(write(post(API + "/tasks"), anonymous, Map.of("title", title))
                        .header("Authorization", "Bearer " + "a".repeat(64)))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void preservesLegacyRowsAcrossAnUpgradeAndKeepsUnownedTasksPrivate() throws Exception {
        String schema = "migration_" + UUID.randomUUID().toString().replace("-", "");
        Flyway.configure().dataSource(dataSource).schemas(schema).target("3").load().migrate();
        UUID id = db.sql("INSERT INTO " + schema + ".tasks (title) VALUES ('legacy') RETURNING id").query(UUID.class).single();
        Flyway.configure().dataSource(dataSource).schemas(schema).load().migrate();
        assertThat(db.sql("SELECT count(*) FROM " + schema + ".tasks WHERE id = :id AND owner_id IS NULL")
                .param("id", id).query(Long.class).single()).isEqualTo(1L);

        UUID legacy = db.sql("INSERT INTO tasks (title) VALUES ('unclaimed') RETURNING id").query(UUID.class).single();
        var ordinary = provision("USER");
        var browser = signIn(ordinary);
        mvc.perform(get(API + "/tasks/" + legacy).session(browser)).andExpect(status().isNotFound());
        postJson("/security/legacy-tasks/" + legacy + "/claim", browser, Map.of("recipientId", ordinary.id()))
                .andExpect(status().isForbidden());
    }

    @Test
    void scopesApprovalDecisionsAndConsumesAnExactApprovalOnce() {
        UUID user = bareAccount();
        UUID other = bareAccount();
        var scope = new ApprovalRequests.Scope("FILE_WRITE", "Replace note contents", "note.txt", ApprovalRequests.Risk.HIGH);
        UUID approval = approvals.request(user, scope, Duration.ofMinutes(2));
        assertThat(approvals.decide(other, approval, ApprovalRequests.State.APPROVED)).isFalse();
        assertThat(approvals.consume(user, approval, scope)).isFalse();
        assertThat(approvals.decide(user, approval, ApprovalRequests.State.APPROVED)).isTrue();
        assertThat(approvals.decide(user, approval, ApprovalRequests.State.CANCELLED)).isFalse();
        assertThat(approvals.consume(user, approval, new ApprovalRequests.Scope("FILE_WRITE", scope.action(), "other.txt", scope.risk()))).isFalse();
        assertThat(approvals.consume(user, approval, scope)).isTrue();
        assertThat(approvals.consume(user, approval, scope)).isFalse();
        for (var decision : java.util.List.of(ApprovalRequests.State.CANCELLED, ApprovalRequests.State.REJECTED)) {
            UUID denied = approvals.request(user, scope, Duration.ofMinutes(2));
            assertThat(approvals.decide(user, denied, decision)).isTrue();
            assertThat(approvals.consume(user, denied, scope)).isFalse();
        }
        UUID expired = approvals.request(user, scope, Duration.ofMinutes(2));
        db.sql("""
                UPDATE approval_requests SET created_at = CURRENT_TIMESTAMP - INTERVAL '2 minutes',
                    expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = :id
                """).param("id", expired).update();
        assertThat(approvals.decide(user, expired, ApprovalRequests.State.APPROVED)).isFalse();
        approvals.expirePending();
        assertThat(db.sql("SELECT state FROM approval_requests WHERE id = :id").param("id", expired).query(String.class).single())
                .isEqualTo("EXPIRED");
    }

    private UUID bareAccount() {
        return db.sql("INSERT INTO users(email, password_hash) VALUES (:email, :hash) RETURNING id")
                .param("email", address()).param("hash", passwords.encode(UUID.randomUUID().toString())).query(UUID.class).single();
    }

    private Account provision(String role) {
        String email = address();
        String password = UUID.randomUUID().toString();
        UUID id = db.sql("INSERT INTO users(email, password_hash) VALUES (:email, :hash) RETURNING id")
                .param("email", email).param("hash", passwords.encode(password)).query(UUID.class).single();
        db.sql("INSERT INTO user_roles (user_id, role_id) SELECT :user, id FROM roles WHERE name = :role")
                .param("user", id).param("role", role).update();
        return new Account(id, email, password);
    }

    private MockHttpSession signIn(Account account) throws Exception {
        var session = new MockHttpSession();
        postJson("/auth/login", session, account.credentials()).andExpect(status().isOk());
        return session;
    }

    private String token(MockHttpSession session) throws Exception {
        var csrf = mvc.perform(get(API + "/auth/csrf").session(session)).andExpect(status().isOk()).andReturn();
        return json.readTree(csrf.getResponse().getContentAsString()).path("token").asText();
    }

    private ResultActions postJson(String path, MockHttpSession session, Object body) throws Exception {
        return mvc.perform(write(post(API + path), session, body));
    }

    private MockHttpServletRequestBuilder write(MockHttpServletRequestBuilder builder, MockHttpSession session, Object body)
            throws Exception {
        return builder.session(session).header("X-CSRF-TOKEN", token(session))
                .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(body));
    }

    private static String address() {
        return UUID.randomUUID() + "@example.test";
    }

    private record Account(UUID id, String email, String password) {
        Map<String, String> credentials() {
            return Map.of("email", email, "password", password);
        }
    }
}
