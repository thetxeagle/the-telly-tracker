import type { PrismaClient } from "@prisma/client"
import { Router, type Response } from "express"
import * as oidc from "openid-client"
import { createHash, randomBytes } from "node:crypto"
import { z } from "zod"
import type { AppConfig } from "./config.js"
import { consumeInvitation, hashInvitationToken, lockAppSettings } from "./registration-policy.js"

const cookieName = "telly_oidc"
const cookiePath = "/api/auth/oidc"
const attemptLifetimeMs = 10 * 60 * 1000
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const inviteSchema = z.string().regex(/^[a-f0-9]{64}$/).optional()
const claimsSchema = z.object({
  email: z.email().max(254).transform((value) => value.toLowerCase()),
  email_verified: z.literal(true),
  name: z.string().trim().max(60).optional().catch(undefined),
})
const groupClaimSchema = z.array(z.string())
const sessionFields = { id: true, sessionVersion: true, isAdmin: true, oidcRolePolicy: true } as const

type GroupMapping = NonNullable<NonNullable<AppConfig["oidc"]>["groupMapping"]>

function resolveGroupRole(mapping: GroupMapping, claim: unknown) {
  const groups = groupClaimSchema.safeParse(claim)
  if (!groups.success) return "denied"
  if (groups.data.some((group) => mapping.adminGroups.includes(group))) return "admin"
  if (groups.data.some((group) => mapping.userGroups.includes(group))) return "member"
  return "denied"
}

function readClaim(claims: Record<string, unknown>, name: string) {
  return Object.hasOwn(claims, name) ? claims[name] : undefined
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex")
}

export function oidcRouter(
  prisma: PrismaClient,
  config: AppConfig,
  setSession: (response: Response, userId: string, sessionVersion: number) => void
) {
  const router = Router()
  const settings = config.oidc
  const redirectUri = new URL(`${cookiePath}/callback`, config.webOrigin)
  const cookieOptions = { httpOnly: true, sameSite: "lax", secure: config.sessionCookieSecure, path: cookiePath } as const
  let discovery: Promise<oidc.Configuration> | undefined

  function getProvider() {
    if (!settings) throw new Error("OIDC is disabled")
    discovery ??= oidc.discovery(
      settings.issuer,
      settings.clientId,
      settings.clientSecret,
      settings.tokenAuthMethod === "client_secret_post" ? oidc.ClientSecretPost() : oidc.ClientSecretBasic(),
      {
        timeout: 8,
        execute: settings.issuer.protocol === "http:"
          ? [oidc.allowInsecureRequests, oidc.enableNonRepudiationChecks]
          : [oidc.enableNonRepudiationChecks],
      }
    ).catch((error: unknown) => {
      discovery = undefined
      throw error
    })
    return discovery
  }

  function fail(response: Response, reason: "unavailable" | "invalid" | "email" | "existing" | "closed" | "invite" | "groups") {
    const url = new URL("/", config.webOrigin)
    url.searchParams.set("sso", reason)
    response.redirect(303, url.href)
  }

  router.use((_request, response, next) => {
    response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" })
    next()
  })

  router.get("/start", async (request, response) => {
    if (!settings) return fail(response, "unavailable")
    const invite = inviteSchema.safeParse(request.query.invite)
    if (!invite.success) return fail(response, "invite")
    const appSettings = await prisma.appSettings.findUnique({
      where: { id: "global" }, select: { setupComplete: true },
    })
    if (!appSettings?.setupComplete) return fail(response, "unavailable")

    const token = randomBytes(32).toString("base64url")
    const state = oidc.randomState()
    const nonce = oidc.randomNonce()
    const codeVerifier = oidc.randomPKCECodeVerifier()
    let authorizationUrl: URL
    try {
      const provider = await getProvider()
      const scopes = ["openid", "email", "profile"]
      const mapping = settings.groupMapping
      if (mapping) {
        const scope = mapping.scope ?? provider.serverMetadata().scopes_supported?.find((name) => name === "groups")
        if (scope && !scopes.includes(scope)) scopes.push(scope)
      }
      authorizationUrl = oidc.buildAuthorizationUrl(provider, {
        redirect_uri: redirectUri.href,
        scope: scopes.join(" "),
        response_mode: "query",
        code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: "S256",
        state,
        nonce,
      })
    } catch {
      return fail(response, "unavailable")
    }

    const previous = tokenSchema.safeParse(request.cookies[cookieName])
    const now = new Date()
    await prisma.$transaction([
      prisma.oidcLoginAttempt.deleteMany({
        where: { OR: [{ expiresAt: { lte: now } }, ...(previous.success ? [{ tokenHash: hashToken(previous.data) }] : [])] },
      }),
      prisma.oidcLoginAttempt.create({
        data: {
          tokenHash: hashToken(token),
          state,
          nonce,
          codeVerifier,
          invitationTokenHash: invite.data ? hashInvitationToken(invite.data) : null,
          expiresAt: new Date(now.getTime() + attemptLifetimeMs),
        },
      }),
    ])
    response.cookie(cookieName, token, { ...cookieOptions, maxAge: attemptLifetimeMs })
    response.redirect(303, authorizationUrl.href)
  })

  router.get("/callback", async (request, response) => {
    if (!settings) return fail(response, "unavailable")
    const token = tokenSchema.safeParse(request.cookies[cookieName])
    if (!token.success) return fail(response, "invalid")
    const callbackUrl = new URL(redirectUri)
    const queryStart = request.originalUrl.indexOf("?")
    if (queryStart < 0) return fail(response, "invalid")
    callbackUrl.search = request.originalUrl.slice(queryStart)
    const attempt = await prisma.oidcLoginAttempt.findUnique({ where: { tokenHash: hashToken(token.data) } })
    const states = callbackUrl.searchParams.getAll("state")
    if (!attempt || states.length !== 1 || states[0] !== attempt.state) return fail(response, "invalid")
    const consumed = await prisma.oidcLoginAttempt.deleteMany({
      where: { tokenHash: attempt.tokenHash, expiresAt: { gt: new Date() } },
    })
    response.clearCookie(cookieName, cookieOptions)
    if (consumed.count !== 1) return fail(response, "invalid")

    let provider: oidc.Configuration
    let tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>
    try {
      provider = await getProvider()
      tokens = await oidc.authorizationCodeGrant(provider, callbackUrl, {
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        pkceCodeVerifier: attempt.codeVerifier,
        idTokenExpected: true,
      })
    } catch {
      return fail(response, "invalid")
    }
    const claims = tokens.claims()
    if (!claims?.sub || claims.sub.length > 255) return fail(response, "invalid")
    const identity = { oidcIssuer: claims.iss, oidcSubject: claims.sub }
    const where = { oidcIssuer_oidcSubject: identity }
    const existing = await prisma.user.findUnique({ where, select: sessionFields })
    const mapping = settings.groupMapping
    if (existing && !mapping && existing.oidcRolePolicy === null) {
      setSession(response, existing.id, existing.sessionVersion)
      response.redirect(303, new URL("/", config.webOrigin).href)
      return
    }

    let profile = claimsSchema.safeParse(claims)
    let groups = mapping && readClaim(claims, mapping.claim)
    const needsGroups = mapping && groups === undefined
    if (((!existing && !profile.success) || needsGroups) && provider.serverMetadata().userinfo_endpoint) {
      try {
        const userInfo = await oidc.fetchUserInfo(provider, tokens.access_token, claims.sub)
        if (!profile.success) profile = claimsSchema.safeParse(userInfo)
        if (needsGroups) groups = readClaim(userInfo, mapping.claim)
      } catch {
        return fail(response, needsGroups ? "groups" : "email")
      }
    }
    const role = mapping ? resolveGroupRole(mapping, groups) : "manual"
    const isAdmin = role === "admin"
    const oidcRolePolicy = role === "denied" ? null : mapping?.policy ?? null

    const result = await prisma.$transaction(async (transaction) => {
      await lockAppSettings(transaction)
      const registered = await transaction.user.findUnique({ where, select: sessionFields })
      if (registered) {
        if (role === "manual" && registered.oidcRolePolicy === null) return registered
        const updated = registered.isAdmin !== isAdmin || registered.oidcRolePolicy !== oidcRolePolicy
          ? await transaction.user.update({
            where: { id: registered.id },
            data: { isAdmin, oidcRolePolicy, sessionVersion: { increment: 1 } },
            select: sessionFields,
          })
          : registered
        return role === "denied" ? "groups" as const : updated
      }
      if (role === "denied") return "groups" as const
      if (!profile.success) return "email" as const
      const { email, name } = profile.data
      const [appSettings, emailOwner] = await Promise.all([
        transaction.appSettings.findUniqueOrThrow({ where: { id: "global" }, select: { setupComplete: true, registrationMode: true } }),
        transaction.user.findUnique({ where: { email }, select: { id: true } }),
      ])
      if (!appSettings.setupComplete) return "unavailable" as const
      if (emailOwner) return "existing" as const
      if (appSettings.registrationMode === "CLOSED") return "closed" as const
      if (attempt.invitationTokenHash) {
        if (!(await consumeInvitation(transaction, email, attempt.invitationTokenHash))) return "invite" as const
      } else if (appSettings.registrationMode === "INVITE_ONLY") {
        return "invite" as const
      }
      return transaction.user.create({
        data: { ...identity, email, name: name || email.split("@", 1)[0], isAdmin, oidcRolePolicy },
        select: sessionFields,
      })
    })
    if (typeof result === "string") return fail(response, result)
    setSession(response, result.id, result.sessionVersion)
    response.redirect(303, new URL("/", config.webOrigin).href)
  })
  return router
}
