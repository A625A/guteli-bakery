CREATE TABLE "owner_email_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(254),
	"provider_fingerprint" varchar(64),
	"verified_at" timestamp with time zone,
	"challenge_digest" varchar(64),
	"challenge_expires_at" timestamp with time zone,
	"enabled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "owner_email_singleton" CHECK ("owner_email_settings"."id" = '00000000-0000-4000-8000-000000000001'),
	CONSTRAINT "owner_email_verification_state" CHECK (("owner_email_settings"."challenge_digest" IS NULL) = ("owner_email_settings"."challenge_expires_at" IS NULL)
        AND ("owner_email_settings"."email" IS NULL) = ("owner_email_settings"."provider_fingerprint" IS NULL)
        AND ("owner_email_settings"."verified_at" IS NULL OR
          ("owner_email_settings"."email" IS NOT NULL AND "owner_email_settings"."challenge_digest" IS NULL))
        AND ("owner_email_settings"."challenge_digest" IS NULL OR "owner_email_settings"."email" IS NOT NULL)
        AND (NOT "owner_email_settings"."enabled" OR "owner_email_settings"."verified_at" IS NOT NULL))
);

--> statement-breakpoint
INSERT INTO "owner_email_settings" ("id") VALUES ('00000000-0000-4000-8000-000000000001');
--> statement-breakpoint
UPDATE "outbox_events"
SET "state" = 'BLOCKED',
    "delivery_status" = CASE WHEN "attempts" > 0 THEN 'UNKNOWN' ELSE 'BLOCKED' END,
    "last_error_code" = 'EMAIL_LEGACY_DISABLED',
    "lease_expires_at" = NULL,
    "attempt_token" = NULL,
    "updated_at" = now()
WHERE "event_type" = 'OWNER_ORDER_EMAIL' AND "state" = 'PENDING';
