CREATE TABLE "bot_replies" (
	"user_message_id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"reply_ids" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "bot_replies_time_idx" ON "bot_replies" USING btree ("created_at");