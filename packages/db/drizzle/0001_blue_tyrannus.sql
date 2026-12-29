ALTER TABLE "matches" ADD COLUMN "mode" text DEFAULT 'ranked' NOT NULL;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "rating" jsonb;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "rating" integer DEFAULT 1000 NOT NULL;--> statement-breakpoint
CREATE INDEX "users_rating_idx" ON "users" USING btree ("rating" DESC NULLS LAST,"matches_won" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_rating_non_negative" CHECK ("users"."rating" >= 0);