ALTER TABLE "matches" DROP CONSTRAINT "matches_ante_positive";--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_ante_not_negative" CHECK ("matches"."ante" >= 0);