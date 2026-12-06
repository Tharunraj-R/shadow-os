package com.shadowos.core.persistence;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
class TaskAvailabilityTests {
    static final String ORIGIN = "http://localhost:5173";
    @Autowired MockMvc mvc;

    @Test
    void returns503WhenDatabaseIsNotConfigured() throws Exception {
        for (String path : new String[]{"/tasks", "/activity", "/auth/me", "/security/audit-logs", "/security/sessions"}) {
            mvc.perform(get("/api/v1" + path))
                    .andExpect(status().isServiceUnavailable())
                    .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                    .andExpect(jsonPath("$.detail").value("PostgreSQL is not configured."));
        }
        for (String path : new String[]{"/tasks", "/auth/login", "/auth/register", "/auth/logout"}) {
            mvc.perform(post("/api/v1" + path).contentType(MediaType.APPLICATION_JSON).content("{}"))
                    .andExpect(status().isServiceUnavailable());
        }
    }

    @Test
    void rejectsForeignOriginsAndOldWriteAuthorizationHeaders() throws Exception {
        mvc.perform(post("/api/v1/tasks").header("Origin", "https://example.com"))
                .andExpect(status().isForbidden());
        mvc.perform(options("/api/v1/tasks")
                        .header("Origin", ORIGIN).header("Access-Control-Request-Method", "POST")
                        .header("Access-Control-Request-Headers", "authorization, x-shadow-intent"))
                .andExpect(status().isForbidden());
    }

    @Test
    void allowsCredentialedTaskPreflightForOnlyExpectedHeadersAndOrigin() throws Exception {
        mvc.perform(options("/api/v1/tasks")
                        .header("Origin", ORIGIN).header("Access-Control-Request-Method", "POST")
                        .header("Access-Control-Request-Headers", "content-type, x-csrf-token"))
                .andExpect(status().isOk())
                .andExpect(header().string("Access-Control-Allow-Origin", ORIGIN))
                .andExpect(header().string("Access-Control-Allow-Credentials", "true"));
        mvc.perform(options("/api/v1/tasks")
                        .header("Origin", ORIGIN).header("Access-Control-Request-Method", "POST")
                        .header("Access-Control-Request-Headers", "x-unexpected"))
                .andExpect(status().isForbidden());
    }
}
