CREATE TABLE `search_profiles` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`name` varchar(100) NOT NULL,
	`role` varchar(150),
	`levels` json NOT NULL,
	`required_technologies` json NOT NULL,
	`excluded_technologies` json NOT NULL,
	`required_keywords` json NOT NULL,
	`excluded_keywords` json NOT NULL,
	`work_formats` json NOT NULL,
	`regions` json NOT NULL,
	`salary_min` decimal(12,2),
	`salary_currency` char(3),
	`salary_period` enum('month','year','hour'),
	`max_age_days` smallint unsigned,
	`enabled_sources` json NOT NULL,
	`archived_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `search_profiles_id` PRIMARY KEY(`id`),
	CONSTRAINT `search_profiles_user_id_uq` UNIQUE(`user_id`,`id`),
	CONSTRAINT `search_profiles_salary_ck` CHECK(`salary_min` IS NULL OR (`salary_min` >= 0 AND `salary_currency` IS NOT NULL AND `salary_period` IS NOT NULL)),
	CONSTRAINT `search_profiles_max_age_ck` CHECK(`max_age_days` > 0),
	INDEX `search_profiles_user_archived_idx` (`user_id`,`archived_at`),
	CONSTRAINT `search_profiles_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint

CREATE TABLE `sources` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`code` varchar(32) character set utf8mb4 collate utf8mb4_nopad_bin NOT NULL,
	`name` varchar(100) NOT NULL,
	`base_url` varchar(2048) NOT NULL,
	`enabled` boolean NOT NULL DEFAULT true,
	`min_interval_seconds` int unsigned NOT NULL,
	`last_fetched_at` datetime(3),
	`next_allowed_at` datetime(3),
	`fetch_locked_until` datetime(3),
	`fetch_lease_token` binary(16),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `sources_id` PRIMARY KEY(`id`),
	CONSTRAINT `sources_code_uq` UNIQUE(`code`),
	CONSTRAINT `sources_min_interval_ck` CHECK(`min_interval_seconds` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint

CREATE TABLE `vacancies` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`source_id` bigint unsigned NOT NULL,
	`external_id` varchar(191) character set utf8mb4 collate utf8mb4_nopad_bin,
	`original_url` varchar(2048) NOT NULL,
	`normalized_url` varchar(2048) NOT NULL,
	`url_hash` binary(32) NOT NULL,
	`title` varchar(255) NOT NULL,
	`company_name` varchar(255),
	`company_normalized` varchar(255),
	`summary` text,
	`description` mediumtext,
	`description_fetched_at` datetime(3),
	`stack` json NOT NULL,
	`work_format` enum('remote','office','hybrid','unknown') NOT NULL DEFAULT 'unknown',
	`location` varchar(255),
	`salary_min` decimal(12,2),
	`salary_max` decimal(12,2),
	`salary_currency` char(3),
	`salary_period` enum('month','year','hour'),
	`published_at` datetime(3),
	`content_hash` binary(32) NOT NULL,
	`raw_payload` json,
	`first_seen_at` datetime(3) NOT NULL,
	`last_seen_at` datetime(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `vacancies_id` PRIMARY KEY(`id`),
	CONSTRAINT `vacancies_source_external_uq` UNIQUE(`source_id`,`external_id`),
	CONSTRAINT `vacancies_url_hash_uq` UNIQUE(`url_hash`),
	CONSTRAINT `vacancies_external_id_ck` CHECK(CHAR_LENGTH(`external_id`) > 0),
	CONSTRAINT `vacancies_salary_ck` CHECK((`salary_min` IS NULL OR `salary_min` >= 0)
          AND (`salary_max` IS NULL OR `salary_max` >= 0)
          AND (`salary_min` IS NULL OR `salary_max` IS NULL OR `salary_max` >= `salary_min`)),
	INDEX `vacancies_source_published_idx` (`source_id`,`published_at`),
	INDEX `vacancies_last_seen_idx` (`last_seen_at`),
	INDEX `vacancies_company_normalized_idx` (`company_normalized`),
	CONSTRAINT `vacancies_source_fk` FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint

CREATE TABLE `user_vacancies` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`vacancy_id` bigint unsigned NOT NULL,
	`search_profile_id` bigint unsigned,
	`status` enum('new','interesting','applied','rejected','archived') NOT NULL DEFAULT 'new',
	`note` text,
	`applied_at` datetime(3),
	`last_matched_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `user_vacancies_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_vacancies_user_vacancy_uq` UNIQUE(`user_id`,`vacancy_id`),
	INDEX `user_vacancies_user_status_created_idx` (`user_id`,`status`,`created_at`,`id`),
	INDEX `user_vacancies_user_created_idx` (`user_id`,`created_at`,`id`),
	INDEX `user_vacancies_user_profile_idx` (`user_id`,`search_profile_id`),
	INDEX `user_vacancies_vacancy_idx` (`vacancy_id`),
	CONSTRAINT `user_vacancies_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `user_vacancies_vacancy_fk` FOREIGN KEY (`vacancy_id`) REFERENCES `vacancies`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `user_vacancies_profile_fk` FOREIGN KEY (`user_id`,`search_profile_id`) REFERENCES `search_profiles`(`user_id`,`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint

CREATE TABLE `scan_jobs` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`search_profile_id` bigint unsigned NOT NULL,
	`idempotency_key` binary(16) NOT NULL,
	`profile_snapshot` json NOT NULL,
	`status` enum('queued','running','completed','partial_failed','failed') NOT NULL,
	`started_at` datetime(3),
	`finished_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `scan_jobs_id` PRIMARY KEY(`id`),
	CONSTRAINT `scan_jobs_user_idempotency_uq` UNIQUE(`user_id`,`idempotency_key`),
	INDEX `scan_jobs_user_created_idx` (`user_id`,`created_at`,`id`),
	INDEX `scan_jobs_status_created_idx` (`status`,`created_at`),
	INDEX `scan_jobs_user_profile_idx` (`user_id`,`search_profile_id`),
	CONSTRAINT `scan_jobs_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `scan_jobs_profile_fk` FOREIGN KEY (`user_id`,`search_profile_id`) REFERENCES `search_profiles`(`user_id`,`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint

CREATE TABLE `scan_tasks` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`scan_job_id` bigint unsigned NOT NULL,
	`source_id` bigint unsigned NOT NULL,
	`status` enum('queued','running','completed','failed') NOT NULL,
	`attempts` smallint unsigned NOT NULL DEFAULT 0,
	`next_attempt_at` datetime(3) NOT NULL,
	`locked_at` datetime(3),
	`locked_until` datetime(3),
	`worker_id` varchar(100) character set utf8mb4 collate utf8mb4_nopad_bin,
	`lease_token` binary(16),
	`started_at` datetime(3),
	`finished_at` datetime(3),
	`error_code` varchar(80) character set utf8mb4 collate utf8mb4_nopad_bin,
	`error_message` varchar(500),
	`found_count` int unsigned NOT NULL DEFAULT 0,
	`matched_count` int unsigned NOT NULL DEFAULT 0,
	`new_count` int unsigned NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `scan_tasks_id` PRIMARY KEY(`id`),
	CONSTRAINT `scan_tasks_job_source_uq` UNIQUE(`scan_job_id`,`source_id`),
	INDEX `scan_tasks_status_next_attempt_idx` (`status`,`next_attempt_at`,`id`),
	INDEX `scan_tasks_status_locked_until_idx` (`status`,`locked_until`),
	INDEX `scan_tasks_source_status_idx` (`source_id`,`status`),
	CONSTRAINT `scan_tasks_job_fk` FOREIGN KEY (`scan_job_id`) REFERENCES `scan_jobs`(`id`) ON DELETE CASCADE,
	CONSTRAINT `scan_tasks_source_fk` FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint

CREATE TABLE `vacancy_sightings` (
	`scan_task_id` bigint unsigned NOT NULL,
	`vacancy_id` bigint unsigned NOT NULL,
	`seen_at` datetime(3) NOT NULL,
	`source_observed_at` datetime(3) NOT NULL,
	`matches_profile` boolean NOT NULL,
	`is_new_for_user` boolean NOT NULL,
	`is_new_global` boolean NOT NULL,
	CONSTRAINT `vacancy_sightings_pk` PRIMARY KEY(`scan_task_id`,`vacancy_id`),
	INDEX `vacancy_sightings_vacancy_observed_idx` (`vacancy_id`,`source_observed_at`),
	INDEX `vacancy_sightings_task_matched_new_idx` (`scan_task_id`,`matches_profile`,`is_new_for_user`),
	CONSTRAINT `vacancy_sightings_task_fk` FOREIGN KEY (`scan_task_id`) REFERENCES `scan_tasks`(`id`) ON DELETE CASCADE,
	CONSTRAINT `vacancy_sightings_vacancy_fk` FOREIGN KEY (`vacancy_id`) REFERENCES `vacancies`(`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint

-- Keep both sources disabled until their channels are approved. The interval is provisional.
INSERT INTO `sources` (`code`, `name`, `base_url`, `enabled`, `min_interval_seconds`) VALUES
    ('dou', 'DOU', 'https://jobs.dou.ua', FALSE, 1),
    ('djinni', 'Djinni', 'https://djinni.co', FALSE, 1);
