ALTER TABLE "Media" ADD COLUMN "backupOwnerId" TEXT,
ADD COLUMN "backupIdentity" JSONB;

CREATE INDEX "Media_backupOwnerId_idx" ON "Media"("backupOwnerId");

ALTER TABLE "Media" ADD CONSTRAINT "Media_backupOwnerId_fkey" FOREIGN KEY ("backupOwnerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
