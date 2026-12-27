ALTER TABLE `users`
    ADD COLUMN `full_name` VARCHAR(120) NULL,
    ADD COLUMN `registration_completed_at` DATETIME(3) NULL;
