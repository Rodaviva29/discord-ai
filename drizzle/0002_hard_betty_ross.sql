CREATE TABLE "discord_channels" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"parent_id" text,
	"oldest_id" text,
	"backfill_done" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discord_dirty" (
	"channel_id" text NOT NULL,
	"day" text NOT NULL,
	CONSTRAINT "discord_dirty_channel_id_day_pk" PRIMARY KEY("channel_id","day")
);
--> statement-breakpoint
CREATE TABLE "discord_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"author_id" text NOT NULL,
	"author_name" text NOT NULL,
	"content" text NOT NULL,
	"reply_to_id" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "discord_messages_channel_time_idx" ON "discord_messages" USING btree ("channel_id","created_at");