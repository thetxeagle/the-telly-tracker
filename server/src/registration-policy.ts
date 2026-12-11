import type { Prisma } from "@prisma/client"
import { createHash } from "node:crypto"

export function shouldGrantAdministrator(firstAccount: boolean, bootstrapAdministrator: boolean) {
  return firstAccount || bootstrapAdministrator
}

export async function lockAppSettings(transaction: Prisma.TransactionClient) {
  await transaction.$executeRaw`INSERT INTO "AppSettings" ("id", "updatedAt") VALUES ('global', CURRENT_TIMESTAMP) ON CONFLICT ("id") DO NOTHING`
  await transaction.$queryRaw`SELECT "id" FROM "AppSettings" WHERE "id" = 'global' FOR UPDATE`
}

export function hashInvitationToken(token: string) {
  return createHash("sha256").update(token).digest("hex")
}

export async function consumeInvitation(transaction: Prisma.TransactionClient, email: string, tokenHash: string) {
  const now = new Date()
  const claimed = await transaction.invitation.updateMany({
    where: { email, tokenHash, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  })
  return claimed.count === 1
}
