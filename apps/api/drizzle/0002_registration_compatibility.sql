UPDATE `users`
SET `email_verified_at` = `registration_completed_at`
WHERE `email_verified_at` IS NULL AND `registration_completed_at` IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `users` DROP COLUMN `registration_completed_at`;
