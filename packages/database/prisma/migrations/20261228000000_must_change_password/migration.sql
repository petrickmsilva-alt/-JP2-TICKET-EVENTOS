-- Force-change-password support for the provisioned director account (and any
-- account provisioned with an initial temporary password).
ALTER TABLE "users" ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;
