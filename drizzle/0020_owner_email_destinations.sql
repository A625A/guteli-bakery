ALTER TABLE "owner_email_settings" DROP CONSTRAINT "owner_email_singleton";--> statement-breakpoint
ALTER TABLE "owner_email_settings" DROP CONSTRAINT "owner_email_verification_state";--> statement-breakpoint
ALTER TABLE "owner_email_settings" ADD CONSTRAINT "owner_email_destinations" CHECK ("owner_email_settings"."id" IN ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'));--> statement-breakpoint
ALTER TABLE "owner_email_settings" ADD CONSTRAINT "owner_email_verification_state" CHECK (("owner_email_settings"."challenge_digest" IS NULL) = ("owner_email_settings"."challenge_expires_at" IS NULL)
        AND ("owner_email_settings"."provider_fingerprint" IS NULL OR "owner_email_settings"."email" IS NOT NULL)
        AND ("owner_email_settings"."provider_fingerprint" IS NOT NULL OR
          ("owner_email_settings"."verified_at" IS NULL AND "owner_email_settings"."challenge_digest" IS NULL))
        AND ("owner_email_settings"."verified_at" IS NULL OR
          ("owner_email_settings"."email" IS NOT NULL AND "owner_email_settings"."challenge_digest" IS NULL))
        AND ("owner_email_settings"."challenge_digest" IS NULL OR "owner_email_settings"."email" IS NOT NULL)
        AND (NOT "owner_email_settings"."enabled" OR "owner_email_settings"."verified_at" IS NOT NULL));--> statement-breakpoint
INSERT INTO "owner_email_settings" ("id") VALUES ('00000000-0000-4000-8000-000000000002');
