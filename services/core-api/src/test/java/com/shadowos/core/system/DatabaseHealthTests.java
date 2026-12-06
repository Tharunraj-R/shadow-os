package com.shadowos.core.system;

import com.shadowos.core.ai.AiGateway;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.Optional;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.boot.availability.ApplicationAvailability;
import org.springframework.boot.availability.ReadinessState;
import org.springframework.http.HttpStatus;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class DatabaseHealthTests {
    private final DataSource dataSource = mock(DataSource.class);
    private final DatabaseHealth health = new DatabaseHealth(Optional.of(dataSource));

    @Test
    void reportsUpAndReturnsConnectionToPool() throws SQLException {
        Connection connection = mock(Connection.class);
        when(dataSource.getConnection()).thenReturn(connection);
        when(connection.isValid(1)).thenReturn(true);

        assertThat(health.status()).isEqualTo(DatabaseHealth.Status.UP);
        verify(connection).close();
    }

    @Test
    void reportsDownAndReturnsInvalidConnectionToPool() throws SQLException {
        Connection connection = mock(Connection.class);
        when(dataSource.getConnection()).thenReturn(connection);

        assertThat(health.status()).isEqualTo(DatabaseHealth.Status.DOWN);
        verify(connection).close();
    }

    @Test
    void reportsConnectionFailureWithoutChangingApiReadiness() throws SQLException {
        when(dataSource.getConnection()).thenThrow(new SQLException());
        ApplicationAvailability availability = mock(ApplicationAvailability.class);
        when(availability.getReadinessState()).thenReturn(ReadinessState.ACCEPTING_TRAFFIC);
        AiGateway ai = mock(AiGateway.class);
        when(ai.status()).thenReturn(AiGateway.Status.UNAVAILABLE);
        SystemController controller = new SystemController(availability, health, ai);

        assertThat(controller.systemStatus().database()).isEqualTo(DatabaseHealth.Status.DOWN);
        assertThat(controller.systemStatus().backend()).isEqualTo(SystemController.BackendStatus.UP);
        assertThat(controller.systemStatus().aiEngine()).isEqualTo(AiGateway.Status.UNAVAILABLE);
        assertThat(controller.health().getStatusCode()).isEqualTo(HttpStatus.OK);
    }
}
