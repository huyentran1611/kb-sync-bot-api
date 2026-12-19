import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1797682485749 implements MigrationInterface {
  name = 'InitialSchema1797682485749';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // uuid_generate_v4() below comes from this extension
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await queryRunner.query(`CREATE TYPE "public"."article_status" AS ENUM('new', 'updated', 'unchanged')`);
    await queryRunner.query(`CREATE TABLE "articles" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "external_id" character varying(64) NOT NULL, "title" character varying(512) NOT NULL, "slug" character varying(512) NOT NULL, "url" text NOT NULL, "markdown_path" text NOT NULL, "content_hash" character varying(64) NOT NULL, "vector_file_id" character varying(128), "status" "public"."article_status" NOT NULL DEFAULT 'new', "last_crawled_at" TIMESTAMP WITH TIME ZONE NOT NULL, "last_synced_at" TIMESTAMP WITH TIME ZONE, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_9c1ca42c1305cb6444a9c2acc45" UNIQUE ("external_id"), CONSTRAINT "UQ_1123ff6815c5b8fec0ba9fec370" UNIQUE ("slug"), CONSTRAINT "PK_0a6e2c450d83e0b6052c2793334" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE TABLE "conversations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_ee34f4f7ced4ec8681f26bf04ef" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE TYPE "public"."chat_role" AS ENUM('user', 'assistant')`);
    await queryRunner.query(`CREATE TABLE "chat_messages" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "conversation_id" uuid NOT NULL, "role" "public"."chat_role" NOT NULL, "content" text NOT NULL, "sources" jsonb NOT NULL DEFAULT '[]', "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_40c55ee0e571e268b0d3cd37d10" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "IDX_3d623662d4ee1219b23cf61e64" ON "chat_messages"  ("conversation_id") `);
    await queryRunner.query(`CREATE TYPE "public"."sync_status" AS ENUM('running', 'success', 'failed')`);
    await queryRunner.query(`CREATE TYPE "public"."sync_trigger" AS ENUM('cron', 'manual', 'cli')`);
    await queryRunner.query(`CREATE TABLE "sync_jobs" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "status" "public"."sync_status" NOT NULL DEFAULT 'running', "trigger" "public"."sync_trigger" NOT NULL DEFAULT 'manual', "total_articles" integer NOT NULL DEFAULT '0', "added_count" integer NOT NULL DEFAULT '0', "updated_count" integer NOT NULL DEFAULT '0', "skipped_count" integer NOT NULL DEFAULT '0', "removed_count" integer NOT NULL DEFAULT '0', "error_message" text, "started_at" TIMESTAMP WITH TIME ZONE NOT NULL, "completed_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_8586b15058c8811de6286052139" PRIMARY KEY ("id"))`);
    await queryRunner.query(`ALTER TABLE "chat_messages" ADD CONSTRAINT "FK_3d623662d4ee1219b23cf61e649" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "chat_messages" DROP CONSTRAINT "FK_3d623662d4ee1219b23cf61e649"`);
    await queryRunner.query(`DROP TABLE "sync_jobs"`);
    await queryRunner.query(`DROP TYPE "public"."sync_trigger"`);
    await queryRunner.query(`DROP TYPE "public"."sync_status"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_3d623662d4ee1219b23cf61e64"`);
    await queryRunner.query(`DROP TABLE "chat_messages"`);
    await queryRunner.query(`DROP TYPE "public"."chat_role"`);
    await queryRunner.query(`DROP TABLE "conversations"`);
    await queryRunner.query(`DROP TABLE "articles"`);
    await queryRunner.query(`DROP TYPE "public"."article_status"`);
  }
}
