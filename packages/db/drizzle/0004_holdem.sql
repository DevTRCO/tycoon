CREATE TABLE "holdem_matches" (
	"id" text PRIMARY KEY NOT NULL,
	"table_id" text NOT NULL,
	"mode" text NOT NULL,
	"players" jsonb NOT NULL,
	"standings" jsonb NOT NULL,
	"rating" jsonb,
	"hands" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "holdem_matches_mode_valid" CHECK ("holdem_matches"."mode" in ('ranked', 'friends', 'solo'))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "holdem_rating" integer DEFAULT 1000 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "holdem_played" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "holdem_won" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "holdem_matches_created_idx" ON "holdem_matches" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "users_holdem_rating_idx" ON "users" USING btree ("holdem_rating" DESC NULLS LAST,"holdem_won" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_holdem_rating_non_negative" CHECK ("users"."holdem_rating" >= 0);