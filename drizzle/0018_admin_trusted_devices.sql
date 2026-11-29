CREATE TABLE "admin_trusted_device" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"identifier" text NOT NULL,
	"cookie_digest" text NOT NULL,
	"user_agent" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	CONSTRAINT "admin_trusted_device_identifier_unique" UNIQUE("identifier")
);
--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "persistent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "trusted_device_id" uuid;--> statement-breakpoint
ALTER TABLE "admin_trusted_device" ADD CONSTRAINT "admin_trusted_device_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_trusted_device_user_idx" ON "admin_trusted_device" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_trusted_device_id_admin_trusted_device_id_fk" FOREIGN KEY ("trusted_device_id") REFERENCES "public"."admin_trusted_device"("id") ON DELETE cascade ON UPDATE no action;