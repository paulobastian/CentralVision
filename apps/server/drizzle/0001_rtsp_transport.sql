CREATE TYPE "public"."rtsp_transport" AS ENUM('tcp', 'udp', 'auto');--> statement-breakpoint
ALTER TABLE "cameras" ADD COLUMN "rtsp_transport" "rtsp_transport" DEFAULT 'tcp' NOT NULL;