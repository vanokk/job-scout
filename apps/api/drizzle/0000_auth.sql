CREATE TABLE IF NOT EXISTS `users` (
	`id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
	`email` VARCHAR(254) NOT NULL,
	`password_hash` VARCHAR(255) NULL,
	`email_verified_at` DATETIME(3) NULL,
	`created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_email_uq` UNIQUE(`email`)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `auth_tokens` (
	`id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
	`user_id` BIGINT UNSIGNED NOT NULL,
	`type` ENUM('email_verification','password_reset') NOT NULL,
	`token_hash` BINARY(32) NOT NULL,
	`expires_at` DATETIME(3) NOT NULL,
	`consumed_at` DATETIME(3) NULL,
	`created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `auth_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `auth_tokens_hash_uq` UNIQUE(`token_hash`),
	CONSTRAINT `auth_tokens_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	INDEX `auth_tokens_user_type_expiry_idx` (`user_id`,`type`,`expires_at`),
	INDEX `auth_tokens_expiry_idx` (`expires_at`)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `user_sessions` (
	`id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
	`user_id` BIGINT UNSIGNED NOT NULL,
	`token_hash` BINARY(32) NOT NULL,
	`expires_at` DATETIME(3) NOT NULL,
	`revoked_at` DATETIME(3) NULL,
	`last_seen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `user_sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_sessions_hash_uq` UNIQUE(`token_hash`),
	CONSTRAINT `user_sessions_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	INDEX `user_sessions_user_revoked_idx` (`user_id`,`revoked_at`),
	INDEX `user_sessions_expiry_idx` (`expires_at`)
);
