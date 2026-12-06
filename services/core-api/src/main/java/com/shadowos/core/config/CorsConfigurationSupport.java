package com.shadowos.core.config;

import java.io.IOException;
import java.util.List;

import com.shadowos.core.api.ApiPaths;
import org.springframework.context.annotation.Bean;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.Ordered;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.DefaultCorsProcessor;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;
import org.springframework.web.filter.CorsFilter;
import tools.jackson.databind.json.JsonMapper;

@Configuration(proxyBeanMethods = false)
class CorsConfigurationSupport {
    @Bean
    FilterRegistrationBean<CorsFilter> corsFilter(JsonMapper jsonMapper) {
        CorsConfiguration api = new CorsConfiguration();
        api.setAllowedOrigins(List.of("http://localhost:5173"));
        api.setAllowedMethods(List.of("GET", "HEAD"));
        api.setAllowedHeaders(List.of("Accept", "Content-Type"));
        api.setAllowCredentials(false);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        CorsConfiguration session = new CorsConfiguration(api);
        session.setAllowedMethods(List.of("GET", "HEAD", "POST", "PATCH", "DELETE"));
        session.setAllowedHeaders(List.of("Accept", "Content-Type", "X-CSRF-TOKEN"));
        session.setAllowCredentials(true);
        source.registerCorsConfiguration(ApiPaths.V1 + "/auth/**", session);
        source.registerCorsConfiguration(ApiPaths.V1 + "/security/**", session);
        CorsConfiguration sessionRead = new CorsConfiguration(api);
        sessionRead.setAllowCredentials(true);
        source.registerCorsConfiguration(ApiPaths.V1 + "/activity", sessionRead);
        source.registerCorsConfiguration(ApiPaths.V1 + "/tasks", session);
        source.registerCorsConfiguration(ApiPaths.V1 + "/tasks/**", session);
        CorsConfiguration ai = new CorsConfiguration(session);
        ai.setAllowedMethods(List.of("GET", "POST"));
        source.registerCorsConfiguration(ApiPaths.V1 + "/ai/**", ai);
        source.registerCorsConfiguration(ApiPaths.V1 + "/**", api);
        source.registerCorsConfiguration("/**", new CorsConfiguration());

        CorsFilter filter = new CorsFilter(source);
        filter.setCorsProcessor(new DefaultCorsProcessor() {
            @Override
            protected void rejectRequest(ServerHttpResponse response) throws IOException {
                response.setStatusCode(HttpStatus.FORBIDDEN);
                response.getHeaders().setContentType(MediaType.APPLICATION_PROBLEM_JSON);
                ProblemDetail problem = ProblemDetail.forStatusAndDetail(
                        HttpStatus.FORBIDDEN, "This cross-origin request is not allowed.");
                response.getBody().write(jsonMapper.writeValueAsBytes(problem));
                response.flush();
            }
        });
        var registration = new FilterRegistrationBean<>(filter);
        registration.setOrder(Ordered.HIGHEST_PRECEDENCE);
        return registration;
    }
}
