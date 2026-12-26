ALTER TABLE "ai_settings" ADD COLUMN "generative_ui" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_user_preferences" ADD COLUMN "generative_ui" boolean DEFAULT true NOT NULL;