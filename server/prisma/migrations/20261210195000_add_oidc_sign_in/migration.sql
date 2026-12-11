ALTER TABLE "User"
  ALTER COLUMN "passwordHash" DROP NOT NULL,
  ADD COLUMN "oidcIssuer" TEXT,
  ADD COLUMN "oidcSubject" TEXT,
  ADD CONSTRAINT "User_oidc_identity_check" CHECK (
    ("oidcIssuer" IS NULL AND "oidcSubject" IS NULL AND "passwordHash" IS NOT NULL)
    OR ("oidcIssuer" IS NOT NULL AND "oidcSubject" IS NOT NULL)
  );

CREATE UNIQUE INDEX "User_oidcIssuer_oidcSubject_key" ON "User"("oidcIssuer", "oidcSubject");

CREATE TABLE "OidcLoginAttempt" (
  "tokenHash" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "nonce" TEXT NOT NULL,
  "codeVerifier" TEXT NOT NULL,
  "invitationTokenHash" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OidcLoginAttempt_pkey" PRIMARY KEY ("tokenHash")
);

CREATE INDEX "OidcLoginAttempt_expiresAt_idx" ON "OidcLoginAttempt"("expiresAt");
