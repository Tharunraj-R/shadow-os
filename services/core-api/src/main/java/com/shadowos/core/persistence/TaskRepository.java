package com.shadowos.core.persistence;

import jakarta.persistence.LockModeType;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

interface TaskRepository extends JpaRepository<TaskEntity, UUID> {
    @Query("""
            select t from TaskEntity t
            where t.ownerId = :owner and (:filter = false or t.completed = :completed)
              and locate(lower(:search), lower(t.title)) > 0
            """)
    Page<TaskEntity> search(@Param("owner") UUID owner, @Param("search") String search, @Param("filter") boolean filter,
                            @Param("completed") boolean completed, Pageable page);

    Optional<TaskEntity> findByIdAndOwnerId(UUID id, UUID ownerId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select t from TaskEntity t where t.id = :id and t.ownerId = :owner")
    Optional<TaskEntity> findForWrite(@Param("id") UUID id, @Param("owner") UUID owner);

    @Modifying
    @Query(value = "insert into account_task_imports (owner_id, source_id) values (:owner, :id) on conflict do nothing",
            nativeQuery = true)
    int claimImport(@Param("owner") UUID owner, @Param("id") UUID id);
}
