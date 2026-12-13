CREATE TYPE "DocumentRole" AS ENUM ('OWNER', 'EDITOR', 'COMMENTER', 'VIEWER');

CREATE TABLE "documents" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "owner_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "documents_owner_id_fkey"
      FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "document_members" (
    "document_id" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "DocumentRole" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_members_pkey" PRIMARY KEY ("document_id", "user_id"),
    CONSTRAINT "document_members_document_id_fkey"
      FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "document_members_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "audit_log" (
    "id" UUID NOT NULL,
    "document_id" TEXT,
    "user_id" UUID,
    "event" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "documents_owner_id_idx" ON "documents"("owner_id");
CREATE INDEX "document_members_user_id_idx" ON "document_members"("user_id");
CREATE INDEX "audit_log_document_id_created_at_idx" ON "audit_log"("document_id", "created_at");

-- Preserve access for existing accounts when the shared demo room is first introduced.
INSERT INTO "documents" ("id", "title", "owner_id")
SELECT 'syncspace-demo', 'Shared demo room', "id"
FROM "users"
WHERE "username" = 'owner'
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "document_members" ("document_id", "user_id", "role")
SELECT
    'syncspace-demo',
    "users"."id",
    CASE "users"."username"
      WHEN 'owner' THEN 'OWNER'::"DocumentRole"
      WHEN 'viewer' THEN 'VIEWER'::"DocumentRole"
      ELSE 'EDITOR'::"DocumentRole"
    END
FROM "users"
JOIN "documents" ON "documents"."id" = 'syncspace-demo'
ON CONFLICT ("document_id", "user_id") DO NOTHING;
