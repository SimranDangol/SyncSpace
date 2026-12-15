-- Email verification is no longer used: accounts are active immediately
-- after signup. Drop the token table and the verified-at column.
DROP TABLE IF EXISTS "email_verification_tokens";

ALTER TABLE "users" DROP COLUMN IF EXISTS "email_verified_at";
