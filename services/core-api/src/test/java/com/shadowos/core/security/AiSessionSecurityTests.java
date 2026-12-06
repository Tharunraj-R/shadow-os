package com.shadowos.core.security;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = "shadow.ai.enabled=false")
@AutoConfigureMockMvc
class AiSessionSecurityTests {
    private static final String AI = "/api/v1/ai";
    private static final String INPUT = "{\"messages\":[{\"role\":\"user\",\"content\":\"Hello\"}]}";
    @MockitoBean Accounts accounts;
    @Autowired MockMvc mvc;

    @Test
    void requiresSessionForDiscoveryAndGeneration() throws Exception {
        for (String path : List.of("/status", "/models", "/providers")) {
            mvc.perform(get(AI + path)).andExpect(status().isUnauthorized());
        }
        for (String path : List.of("/chat", "/chat/stream")) {
            mvc.perform(post(AI + path).with(csrf().asHeader()).contentType(MediaType.APPLICATION_JSON)
                    .content(INPUT)).andExpect(status().isUnauthorized());
        }
    }

    @Test
    void preservesCsrfAndSessionRulesOnStreamingDispatch() throws Exception {
        var session = activeSession();
        mvc.perform(get(AI + "/status").session(session))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("NOT_CONFIGURED"));
        mvc.perform(post(AI + "/chat/stream").session(session).contentType(MediaType.APPLICATION_JSON).content(INPUT))
                .andExpect(status().isForbidden());
        var response = mvc.perform(post(AI + "/chat/stream").session(session).with(csrf().asHeader())
                        .contentType(MediaType.APPLICATION_JSON).content(INPUT))
                .andExpect(request().asyncStarted()).andReturn();
        mvc.perform(asyncDispatch(response)).andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("ai_not_configured"));
    }

    private MockHttpSession activeSession() {
        var profile = new Accounts.ProfileView(UUID.randomUUID(), "test@example.invalid", List.of("USER"), List.of());
        when(accounts.profile(profile.id())).thenReturn(Optional.of(profile));
        var context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(SecurityConfiguration.authentication(profile));
        var session = new MockHttpSession();
        session.setAttribute(SecurityConfiguration.SESSION_STARTED, System.currentTimeMillis());
        session.setAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY, context);
        return session;
    }
}
