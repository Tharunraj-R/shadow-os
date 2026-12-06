package com.shadowos.core.ai;

import java.time.Duration;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.web.servlet.config.annotation.AsyncSupportConfigurer;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration(proxyBeanMethods = false)
class AiAsyncConfiguration {
    @Bean(defaultCandidate = false)
    ThreadPoolTaskExecutor aiMvcExecutor() {
        var executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(2);
        executor.setMaxPoolSize(2);
        executor.setQueueCapacity(0);
        executor.setThreadNamePrefix("ai-mvc-");
        return executor;
    }

    @Bean
    WebMvcConfigurer aiMvcAsync(AiProperties settings,
                               @Qualifier("aiMvcExecutor") ThreadPoolTaskExecutor executor) {
        return new WebMvcConfigurer() {
            @Override
            public void configureAsyncSupport(AsyncSupportConfigurer configurer) {
                configurer.setTaskExecutor(executor);
                configurer.setDefaultTimeout(settings.requestTimeout().plus(Duration.ofSeconds(5)).toMillis());
            }
        };
    }
}
