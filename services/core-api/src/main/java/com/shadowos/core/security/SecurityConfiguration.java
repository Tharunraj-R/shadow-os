package com.shadowos.core.security;

import java.io.IOException;
import java.time.Duration;
import java.util.Optional;
import java.util.UUID;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.security.web.csrf.CsrfFilter;
import org.springframework.security.web.csrf.HttpSessionCsrfTokenRepository;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.OrRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.web.filter.OncePerRequestFilter;
import tools.jackson.databind.json.JsonMapper;

@Configuration(proxyBeanMethods = false)
@EnableWebSecurity
class SecurityConfiguration {
    static final String SESSION_STARTED = "shadow.session.started";
    static final Duration MAX_SESSION_AGE = Duration.ofHours(8);
    private static final String API = "/api/v1";
    private static final PathPatternRequestMatcher.Builder PATHS = PathPatternRequestMatcher.withDefaults();
    private static final RequestMatcher CSRF = PATHS.matcher(HttpMethod.GET, API + "/auth/csrf");
    private static final RequestMatcher LOGOUT = PATHS.matcher(HttpMethod.POST, API + "/auth/logout");
    private static final RequestMatcher TASKS = new OrRequestMatcher(
            PATHS.matcher(API + "/tasks/**"), PATHS.matcher(API + "/activity"));
    private static final RequestMatcher ACCOUNT_API = new OrRequestMatcher(
            PATHS.matcher(API + "/auth/**"), PATHS.matcher(API + "/security/**"),
            PATHS.matcher(API + "/ai/**"), TASKS);

    @Bean
    UserDetailsService disableGeneratedAccount() {
        return username -> { throw new UsernameNotFoundException("Invalid credentials."); };
    }

    @Bean
    PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder(12);
    }

    @Bean
    HttpSessionSecurityContextRepository contexts() {
        return new HttpSessionSecurityContextRepository();
    }

    @Bean
    HttpSessionCsrfTokenRepository csrfTokens() {
        return new HttpSessionCsrfTokenRepository();
    }

    @Bean
    SecurityFilterChain security(HttpSecurity http, Optional<Accounts> accounts, JsonMapper json,
            HttpSessionSecurityContextRepository contexts, HttpSessionCsrfTokenRepository csrfTokens) throws Exception {
        http.formLogin(AbstractHttpConfigurer::disable)
                .httpBasic(AbstractHttpConfigurer::disable)
                .logout(AbstractHttpConfigurer::disable)
                .requestCache(AbstractHttpConfigurer::disable)
                .securityContext(context -> context.securityContextRepository(contexts))
                .csrf(csrf -> csrf.csrfTokenRepository(csrfTokens))
                .exceptionHandling(errors -> errors
                        .authenticationEntryPoint((req, res, ex) -> problem(res, json, HttpStatus.UNAUTHORIZED, "Sign in to continue."))
                        .accessDeniedHandler((req, res, ex) -> problem(res, json, HttpStatus.FORBIDDEN, "Access denied or CSRF token invalid.")))
                .addFilterBefore(new AccountSessionFilter(accounts, json), CsrfFilter.class)
                .authorizeHttpRequests(rules -> rules
                        .requestMatchers(HttpMethod.GET, API + "/health", API + "/system/status", API + "/modules",
                                "/actuator/health").permitAll()
                        .requestMatchers(CSRF).permitAll()
                        .requestMatchers(HttpMethod.POST, API + "/auth/register", API + "/auth/login").permitAll()
                        .requestMatchers(HttpMethod.GET, API + "/auth/me", API + "/security/permissions").authenticated()
                        .requestMatchers(HttpMethod.GET, API + "/ai/status", API + "/ai/providers",
                                API + "/ai/models").authenticated()
                        .requestMatchers(HttpMethod.POST, API + "/ai/chat", API + "/ai/chat/stream").authenticated()
                        .requestMatchers(LOGOUT).authenticated()
                        .requestMatchers(HttpMethod.GET, API + "/security/sessions").hasAuthority("SESSION_READ")
                        .requestMatchers(HttpMethod.GET, API + "/security/audit-logs").hasAuthority("AUDIT_READ")
                        .requestMatchers(HttpMethod.POST, API + "/security/legacy-tasks/*/claim").hasAuthority("ROLE_OWNER")
                        .requestMatchers(TASKS).hasAuthority("TASK_ACCESS")
                        .anyRequest().denyAll());
        return http.build();
    }

    static UsernamePasswordAuthenticationToken authentication(Accounts.ProfileView profile) {
        var authorities = java.util.stream.Stream.concat(profile.permissions().stream(),
                profile.roles().stream().map(role -> "ROLE_" + role)).map(SimpleGrantedAuthority::new).toList();
        return UsernamePasswordAuthenticationToken.authenticated(profile.id(), null, authorities);
    }

    static void problem(HttpServletResponse response, JsonMapper json, HttpStatus status, String detail) throws IOException {
        response.setStatus(status.value());
        response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
        response.getOutputStream().write(json.writeValueAsBytes(ProblemDetail.forStatusAndDetail(status, detail)));
    }

    private static final class AccountSessionFilter extends OncePerRequestFilter {
        private final Optional<Accounts> accounts;
        private final JsonMapper json;

        private AccountSessionFilter(Optional<Accounts> accounts, JsonMapper json) {
            this.accounts = accounts;
            this.json = json;
        }

        @Override
        protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                throws IOException, ServletException {
            if (!ACCOUNT_API.matches(request)) {
                chain.doFilter(request, response);
                return;
            }
            if (accounts.isEmpty()) {
                if (CSRF.matches(request)) chain.doFilter(request, response);
                else problem(response, json, HttpStatus.SERVICE_UNAVAILABLE, "PostgreSQL is not configured.");
                return;
            }
            if (LOGOUT.matches(request)) {
                chain.doFilter(request, response);
                return;
            }

            var context = SecurityContextHolder.getContext();
            if (context.getAuthentication() != null && context.getAuthentication().getPrincipal() instanceof UUID user) {
                var session = request.getSession(false);
                Object started = session == null ? null : session.getAttribute(SESSION_STARTED);
                Optional<Accounts.ProfileView> profile;
                try {
                    profile = started instanceof Long time && System.currentTimeMillis() - time < MAX_SESSION_AGE.toMillis()
                            ? accounts.get().profile(user) : Optional.empty();
                } catch (DataAccessException exception) {
                    problem(response, json, HttpStatus.SERVICE_UNAVAILABLE, "PostgreSQL is unavailable.");
                    return;
                }
                if (profile.isEmpty()) {
                    SecurityContextHolder.clearContext();
                    if (session != null) session.invalidate();
                } else {
                    var refreshed = SecurityContextHolder.createEmptyContext();
                    refreshed.setAuthentication(authentication(profile.get()));
                    SecurityContextHolder.setContext(refreshed);
                }
            }
            chain.doFilter(request, response);
        }
    }
}
