CREATE TABLE "document_branches" (
    "id" UUID NOT NULL,
    "document_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "document_name" TEXT NOT NULL,
    "snapshot" BYTEA NOT NULL,
    "base_content" JSONB NOT NULL DEFAULT '[]',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_branches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "document_branches_document_id_fkey"
      FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "document_branches_created_by_fkey"
      FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "document_branches_document_name_key"
  ON "document_branches"("document_name");
CREATE UNIQUE INDEX "document_branches_document_id_name_key"
  ON "document_branches"("document_id", "name");
CREATE INDEX "document_branches_document_id_created_at_idx"
  ON "document_branches"("document_id", "created_at");
