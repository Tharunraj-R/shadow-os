package com.shadowos.core.system;

import java.sql.Connection;
import java.sql.SQLException;
import java.util.Optional;
import javax.sql.DataSource;
import org.springframework.stereotype.Component;

@Component
class DatabaseHealth {
    private final Optional<DataSource> dataSource;

    DatabaseHealth(Optional<DataSource> dataSource) {
        this.dataSource = dataSource;
    }

    Status status() {
        if (dataSource.isEmpty()) {
            return Status.NOT_CONFIGURED;
        }
        try (Connection connection = dataSource.get().getConnection()) {
            return connection.isValid(1) ? Status.UP : Status.DOWN;
        } catch (SQLException exception) {
            return Status.DOWN;
        }
    }

    enum Status { UP, DOWN, NOT_CONFIGURED }
}
