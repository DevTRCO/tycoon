CREATE TABLE "ledger" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ledger_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" text NOT NULL,
	"delta" bigint NOT NULL,
	"reason" text NOT NULL,
	"match_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_reason_valid" CHECK ("ledger"."reason" in ('signup', 'daily_bonus', 'refill', 'ante', 'payout', 'refund')),
	CONSTRAINT "ledger_match_id_presence" CHECK (("ledger"."reason" in ('ante', 'payout', 'refund')) = ("ledger"."match_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" text PRIMARY KEY NOT NULL,
	"table_id" text NOT NULL,
	"ante" integer NOT NULL,
	"status" text DEFAULT 'started' NOT NULL,
	"players" jsonb NOT NULL,
	"standings" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "matches_status_valid" CHECK ("matches"."status" in ('started', 'settled', 'refunded')),
	CONSTRAINT "matches_ante_positive" CHECK ("matches"."ante" > 0)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"chips" bigint DEFAULT 0 NOT NULL,
	"last_bonus_at" timestamp with time zone,
	"matches_played" integer DEFAULT 0 NOT NULL,
	"matches_won" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_chips_non_negative" CHECK ("users"."chips" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ledger" ADD CONSTRAINT "ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_user_reason_match_uq" ON "ledger" USING btree ("user_id","reason","match_id") WHERE match_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_signup_uq" ON "ledger" USING btree ("user_id") WHERE reason = 'signup';--> statement-breakpoint
CREATE INDEX "ledger_user_idx" ON "ledger" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "matches_started_players_idx" ON "matches" USING gin ("players") WHERE status = 'started';--> statement-breakpoint
CREATE INDEX "users_leaderboard_idx" ON "users" USING btree ("chips" DESC NULLS LAST,"matches_won" DESC NULLS LAST);