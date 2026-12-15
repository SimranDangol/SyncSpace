CREATE TABLE "document_comments" (
    "id" UUID NOT NULL,
    "document_id" TEXT NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "anchor_text" TEXT,
    "mentions" JSONB NOT NULL DEFAULT '[]',
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_comments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "document_comments_document_id_resolved_created_at_idx"
    ON "document_comments"("document_id", "resolved", "created_at");

ALTER TABLE "document_comments"
    ADD CONSTRAINT "document_comments_document_id_fkey"
    FOREIGN KEY ("document_id") REFERENCES "documents"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "document_comments"
    ADD CONSTRAINT "document_comments_author_id_fkey"
    FOREIGN KEY ("author_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
