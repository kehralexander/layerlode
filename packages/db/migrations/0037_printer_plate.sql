CREATE TYPE "public"."plate_check" AS ENUM('used', 'always', 'never');--> statement-breakpoint
CREATE TYPE "public"."plate_state" AS ENUM('clear', 'used', 'unknown');--> statement-breakpoint
ALTER TABLE "print_hosts" ADD COLUMN "plate_state" "plate_state" DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "print_hosts" ADD COLUMN "plate_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "print_hosts" ADD COLUMN "plate_cleared_by" text;--> statement-breakpoint
ALTER TABLE "print_hosts" ADD COLUMN "plate_check" "plate_check" DEFAULT 'used' NOT NULL;--> statement-breakpoint
ALTER TABLE "print_hosts" ADD CONSTRAINT "print_hosts_plate_cleared_by_user_id_fk" FOREIGN KEY ("plate_cleared_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;