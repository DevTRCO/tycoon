CREATE TABLE "goal_progress" (
	"user_id" text NOT NULL,
	"period" text NOT NULL,
	"goal_id" text NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	CONSTRAINT "goal_progress_user_id_period_goal_id_pk" PRIMARY KEY("user_id","period","goal_id"),
	CONSTRAINT "goal_progress_non_negative" CHECK ("goal_progress"."progress" >= 0)
);
--> statement-breakpoint
CREATE TABLE "season_claims" (
	"user_id" text NOT NULL,
	"season_id" text NOT NULL,
	"step" integer NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "season_claims_user_id_season_id_step_pk" PRIMARY KEY("user_id","season_id","step")
);
--> statement-breakpoint
CREATE TABLE "season_progress" (
	"user_id" text NOT NULL,
	"season_id" text NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "season_progress_user_id_season_id_pk" PRIMARY KEY("user_id","season_id"),
	CONSTRAINT "season_progress_non_negative" CHECK ("season_progress"."points" >= 0)
);
--> statement-breakpoint
CREATE TABLE "solo_matches" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"place" integer NOT NULL,
	"rounds" integer NOT NULL,
	"level" text NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_equipped" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"item_id" text NOT NULL,
	CONSTRAINT "user_equipped_user_id_kind_pk" PRIMARY KEY("user_id","kind")
);
--> statement-breakpoint
CREATE TABLE "user_items" (
	"user_id" text NOT NULL,
	"item_id" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_items_user_id_item_id_pk" PRIMARY KEY("user_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "ledger" DROP CONSTRAINT "ledger_reason_valid";--> statement-breakpoint
ALTER TABLE "goal_progress" ADD CONSTRAINT "goal_progress_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "season_claims" ADD CONSTRAINT "season_claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "season_progress" ADD CONSTRAINT "season_progress_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solo_matches" ADD CONSTRAINT "solo_matches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_equipped" ADD CONSTRAINT "user_equipped_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_items" ADD CONSTRAINT "user_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "solo_matches_user_idx" ON "solo_matches" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "ledger" ADD CONSTRAINT "ledger_reason_valid" CHECK ("ledger"."reason" in ('signup', 'daily_bonus', 'refill', 'ante', 'payout', 'refund', 'goal', 'season', 'shop'));