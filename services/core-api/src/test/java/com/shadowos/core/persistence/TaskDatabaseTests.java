package com.shadowos.core.persistence;

import jakarta.persistence.EntityManager;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.MediaType;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.json.JsonMapper;

import static org.hamcrest.Matchers.hasItems;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isA;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("database")
@EnabledIfEnvironmentVariable(named = "SHADOW_TEST_DB_URL", matches = "jdbc:postgresql://127\\.0\\.0\\.1:[0-9]+/shadow_os_phase5_test")
class TaskDatabaseTests {
    private static final String TASKS = "/api/v1/tasks";
    @Autowired MockMvc mvc;
    @Autowired JsonMapper json;
    @Autowired EntityManager entityManager;
    @Autowired JdbcClient db;
    private MockHttpSession session;
    @MockitoSpyBean ActivityService activity;
    @Autowired org.springframework.security.crypto.password.PasswordEncoder passwords;

    @DynamicPropertySource
    static void isolatedDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> System.getenv("SHADOW_TEST_DB_URL"));
        registry.add("spring.datasource.username", () -> System.getenv("SHADOW_TEST_DB_USERNAME"));
        registry.add("spring.datasource.password", () -> System.getenv().getOrDefault("SHADOW_TEST_DB_PASSWORD", ""));

    }

    @BeforeEach
    void signIn() throws Exception {
        String email = UUID.randomUUID() + "@example.test";
        String password = UUID.randomUUID().toString();
        db.sql("""
                WITH account AS (INSERT INTO users(email, password_hash)
                    VALUES (:email, :hash) RETURNING id)
                INSERT INTO user_roles (user_id, role_id)
                SELECT account.id, roles.id FROM account CROSS JOIN roles WHERE roles.name = 'USER'
                """).param("email", email).param("hash", passwords.encode(password)).update();
        var csrf = mvc.perform(get("/api/v1/auth/csrf")).andExpect(status().isOk()).andReturn();
        var browser = (MockHttpSession) csrf.getRequest().getSession(false);
        String token = json.readTree(csrf.getResponse().getContentAsString()).path("token").asText();
        session = (MockHttpSession) mvc.perform(post("/api/v1/auth/login").session(browser)
                .header("X-CSRF-TOKEN", token).contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(java.util.Map.of("email", email, "password", password))))
                .andExpect(status().isOk()).andReturn().getRequest().getSession(false);
    }

    @Test
    void createsReadsEditsCompletesReopensDeletesAndRetainsHistory() throws Exception {
        String title = UUID.randomUUID().toString();
        String renamed = title + " renamed";
        String path = create(title);
        mvc.perform(read(path)).andExpect(status().isOk()).andExpect(jsonPath("$.title").value(title))
                .andExpect(jsonPath("$.completed").value(false))
                .andExpect(jsonPath("$.createdAt").isString());
        mvc.perform(write(patch(path), "{\"title\":\"" + renamed + "\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.title").value(renamed));
        mvc.perform(write(patch(path), "{\"completed\":true}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.completed").value(true));
        mvc.perform(write(patch(path), "{\"completed\":false}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.completed").value(false));
        mvc.perform(write(delete(path), null)).andExpect(status().isNoContent());
        mvc.perform(read(path)).andExpect(status().isNotFound());
        mvc.perform(read("/api/v1/activity").param("size", "100")).andExpect(status().isOk())
                .andExpect(jsonPath("$.items[*].message", hasItems("Created task: " + title,
                        "Edited task: " + renamed, "Completed task: " + renamed,
                        "Reopened task: " + renamed, "Deleted task: " + renamed)));
    }

    @Test
    void searchesByLiteralSubstringAndFiltersWithBoundedPagination() throws Exception {
        String key = UUID.randomUUID().toString();
        String first = create(key + " A%_");
        String second = create(key + " B");
        mvc.perform(write(patch(second), "{\"completed\":true}")).andExpect(status().isOk());
        mvc.perform(read(TASKS).param("search", key.toUpperCase(java.util.Locale.ROOT)).param("size", "1"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].title").value(key + " B"))
                .andExpect(jsonPath("$.total").value(2)).andExpect(jsonPath("$.hasNext").value(true));
        mvc.perform(read(TASKS).param("search", key).param("size", "1").param("page", "1"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].title").value(key + " A%_"))
                .andExpect(jsonPath("$.hasNext").value(false));
        mvc.perform(read(TASKS).param("search", key).param("completed", "true"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].completed").value(true));
        mvc.perform(read(TASKS).param("search", "%_").param("completed", "false"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[*].id",
                        hasItems(first.substring(TASKS.length() + 1))));
    }

    @Test
    void rejectsInvalidRequestsAndMissingTasks() throws Exception {
        for (String body : new String[]{"{}", "{\"title\":\" \"}", "{\"title\":42}",
                "{\"title\":\"ok\",\"extra\":true}", "{\"title\":\"" + "a".repeat(201) + "\"}",
                "{\"title\":\"first\",\"title\":\"second\"}"}) {
            mvc.perform(write(post(TASKS), body)).andExpect(status().isBadRequest());
        }
        mvc.perform(write(post(TASKS), "{\"title\":\"\\u00a0\"}")).andExpect(status().isBadRequest());
        mvc.perform(read(TASKS + "/1-1-1-1-1")).andExpect(status().isBadRequest());
        mvc.perform(read(TASKS).param("size", "101")).andExpect(status().isBadRequest());
        mvc.perform(read(TASKS).param("page", "-1")).andExpect(status().isBadRequest());
        mvc.perform(read(TASKS).param("completed", "yes")).andExpect(status().isBadRequest());
        mvc.perform(read(TASKS).param("sort", "id")).andExpect(status().isBadRequest());
        String missing = TASKS + "/" + UUID.randomUUID();
        mvc.perform(write(patch(missing), "{\"completed\":\"true\"}")).andExpect(status().isBadRequest());
        mvc.perform(write(patch(missing), "{\"title\":\"ok\"}")).andExpect(status().isNotFound());
        mvc.perform(write(delete(missing), null)).andExpect(status().isNotFound());
    }

    @Test
    void rollsBackTaskAndActivityWhenActivityFails() throws Exception {
        String title = UUID.randomUUID().toString();
        doAnswer(call -> {
            call.callRealMethod();
            entityManager.flush();
            throw new DataAccessResourceFailureException("Simulated storage failure");
        }).when(AopTestUtils.<ActivityService>getUltimateTargetObject(activity)).record(isA(UUID.class), isA(UUID.class), eq("Created"), eq(title));
        mvc.perform(write(post(TASKS), "{\"title\":\"" + title + "\"}"))
                .andExpect(status().isServiceUnavailable());
        mvc.perform(read(TASKS).param("search", title)).andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(0));
        mvc.perform(read("/api/v1/activity")).andExpect(status().isOk())
                .andExpect(jsonPath("$.items[?(@.message == 'Created task: " + title + "')]").isEmpty());
    }

    @Test
    void deduplicatesImportsEvenAfterDeletingTheImportedTask() throws Exception {
        String source = UUID.randomUUID().toString();
        String body = "{\"tasks\":[{\"sourceId\":\"" + source + "\",\"title\":\"" + source
                + "\",\"completed\":true}]}";
        mvc.perform(write(post(TASKS + "/import"), body)).andExpect(status().isOk())
                .andExpect(jsonPath("$.imported").value(1)).andExpect(jsonPath("$.skipped").value(0));
        String data = mvc.perform(read(TASKS).param("search", source)).andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].completed").value(true)).andReturn().getResponse().getContentAsString();
        String id = json.readTree(data).path("items").path(0).path("id").asText();
        mvc.perform(write(delete(TASKS + "/" + id), null)).andExpect(status().isNoContent());
        mvc.perform(write(post(TASKS + "/import"), body)).andExpect(status().isOk())
                .andExpect(jsonPath("$.imported").value(0)).andExpect(jsonPath("$.skipped").value(1));
    }

    private String create(String title) throws Exception {
        return mvc.perform(write(post(TASKS), "{\"title\":\"" + title + "\"}"))
                .andExpect(status().isCreated()).andExpect(header().exists("Location"))
                .andReturn().getResponse().getHeader("Location");
    }

    private MockHttpServletRequestBuilder read(String path) {
        return get(path).session(session);
    }

    private MockHttpServletRequestBuilder write(MockHttpServletRequestBuilder request, String body) throws Exception {
        var csrf = mvc.perform(read("/api/v1/auth/csrf")).andExpect(status().isOk()).andReturn();
        String token = json.readTree(csrf.getResponse().getContentAsString()).path("token").asText();
        request.session(session).header("Origin", TaskAvailabilityTests.ORIGIN).header("X-CSRF-TOKEN", token);
        return body == null ? request : request.contentType(MediaType.APPLICATION_JSON).content(body);
    }
}