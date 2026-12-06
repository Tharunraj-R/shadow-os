package com.shadowos.core.persistence;

import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

interface ActivityLogRepository extends JpaRepository<ActivityLogEntity, UUID> {
    Page<ActivityLogEntity> findAllByOwnerId(UUID ownerId, Pageable page);
}
