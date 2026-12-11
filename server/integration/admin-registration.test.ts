import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import type { Server } from "node:http"
import test from "node:test"
import { PrismaClient } from "@prisma/client"
import bcrypt from "bcryptjs"
import { oidcClientId, oidcClientSecret, startOidcProvider } from "./helpers/oidc-provider.js"

const provider = await startOidcProvider()
const suffix = `${Date.now()}-${process.pid}`
const adminEmail = `admin-${suffix}@telly.test`
const inviteeEmail = `invitee-${suffix}@telly.test`
const ssoEmail = `sso-${suffix}@telly.test`
const ssoInviteeEmail = `sso-invited-${suffix}@telly.test`
const groupAdminEmail = `sso-group-admin-${suffix}@telly.test`
const groupMemberEmail = `sso-group-member-${suffix}@telly.test`
const password = "integration-password"
process.env.JWT_SECRET = "admin-integration-secret-at-least-32-characters"
process.env.NODE_ENV = "test"
process.env.TMDB_ACCESS_TOKEN = ""
process.env.WEB_ORIGIN = "http://127.0.0.1:5173"
process.env.OIDC_ISSUER_URL = provider.issuer
process.env.OIDC_CLIENT_ID = oidcClientId
process.env.OIDC_CLIENT_SECRET = oidcClientSecret
process.env.OIDC_TOKEN_AUTH_METHOD = "client_secret_basic"
process.env.OIDC_ADMIN_GROUPS = ""
process.env.OIDC_USER_GROUPS = ""
process.env.ADMIN_EMAILS = ssoEmail

const { app } = await import("../src/server.js")
const prisma = new PrismaClient()
const initialSettings = await prisma.appSettings.findUnique({ where: { id: "global" } })

async function withServer(run: (origin: string) => Promise<void>, application = app) {
  const server = await new Promise<Server>((resolve) => {
    const listening = application.listen(0, "127.0.0.1", () => resolve(listening))
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Test server did not bind to TCP")
  try {
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

test.after(async () => {
  await provider.close()
  await prisma.user.deleteMany({ where: { email: { in: [adminEmail, inviteeEmail, ssoEmail, ssoInviteeEmail, groupAdminEmail, groupMemberEmail] } } })
  await prisma.appSettings.upsert({
    where: { id: "global" },
    update: { registrationMode: initialSettings?.registrationMode ?? "OPEN", setupComplete: initialSettings?.setupComplete ?? false },
    create: { id: "global", registrationMode: "OPEN" },
  })
  await prisma.$disconnect()
})

function responseCookie(response: Response, name: string) {
  return response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`))?.split(";", 1)[0] ?? ""
}

test("OIDC provisions members under registration policy and preserves the local administrator", async () => {
  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: { name: "Integration Admin", email: adminEmail, passwordHash: await bcrypt.hash(password, 4), isAdmin: true },
  })
  await prisma.appSettings.upsert({
    where: { id: "global" },
    update: { setupComplete: true, registrationMode: "OPEN" },
    create: { id: "global", setupComplete: true, registrationMode: "OPEN" },
  })

  await withServer(async (origin) => {
    function call(path: string, method = "GET", cookie = "", body?: object) {
      return fetch(`${origin}${path}`, {
        method, redirect: "manual",
        headers: { Cookie: cookie, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      })
    }
    async function start(claims: Record<string, unknown>, invite?: string) {
      const response = await call(`/api/auth/oidc/start${invite ? `?invite=${invite}` : ""}`)
      assert.equal(response.status, 303)
      const auth = new URL(response.headers.get("location")!)
      assert.equal(auth.searchParams.get("redirect_uri"), "http://127.0.0.1:5173/api/auth/oidc/callback")
      assert.equal(auth.searchParams.get("code_challenge_method"), "S256")
      const callback = provider.authorize(auth, claims)
      return { path: callback.pathname + callback.search, cookie: responseCookie(response, "telly_oidc") }
    }
    async function signIn(claims: Record<string, unknown>, invite?: string) {
      const attempt = await start(claims, invite)
      return call(attempt.path, "GET", attempt.cookie)
    }
    function assertSsoError(response: Response, error: string) {
      assert.equal(new URL(response.headers.get("location")!).searchParams.get("sso"), error)
      assert.equal(responseCookie(response, "telly_session"), "")
    }

    const local = await call("/api/auth/login", "POST", "", { email: adminEmail, password })
    const adminCookie = responseCookie(local, "telly_session")
    assert.ok(adminCookie)
    const identity = { sub: "oidc-member", email: ssoEmail, email_verified: true, name: "SSO Member" }
    const attempt = await start(identity)
    assertSsoError(await call(attempt.path), "invalid")
    const mismatchedState = new URL(attempt.path, origin)
    mismatchedState.searchParams.set("state", "wrong-state")
    assertSsoError(await call(mismatchedState.pathname + mismatchedState.search, "GET", attempt.cookie), "invalid")
    assertSsoError(await signIn({ ...identity, nonce: "wrong-nonce" }), "invalid")
    assertSsoError(await signIn({ ...identity, email_verified: false }), "email")
    assertSsoError(await signIn({ ...identity, email: adminEmail }), "existing")
    assert.equal(await prisma.user.count({ where: { oidcSubject: identity.sub } }), 0)

    const completed = await Promise.all([call(attempt.path, "GET", attempt.cookie), call(attempt.path, "GET", attempt.cookie)])
    const created = completed.filter((response) => responseCookie(response, "telly_session"))
    assert.equal(created.length, 1)
    const memberCookie = responseCookie(created[0], "telly_session")
    const member = await prisma.user.findUniqueOrThrow({ where: { email: ssoEmail } })
    assert.equal(member.oidcIssuer, provider.issuer)
    assert.equal(member.oidcSubject, identity.sub)
    assert.equal(member.passwordHash, null)
    assert.equal(member.isAdmin, false)

    const rolePath = `/api/admin/users/${member.id}/role`
    const adminPath = `/api/admin/users/${admin.id}/role`
    assert.equal((await call("/api/admin/overview", "GET", memberCookie)).status, 403)
    assert.equal((await call(rolePath, "PATCH", memberCookie, { isAdmin: true })).status, 403)
    assert.equal((await call("/api/account/passkeys/options", "POST", memberCookie)).status, 403)
    assert.equal((await call("/api/auth/login", "POST", "", { email: ssoEmail, password })).status, 401)
    assert.equal((await call("/api/auth/password-reset/request", "POST", "", { email: ssoEmail })).status, 202)
    assert.equal(await prisma.passwordResetToken.count({ where: { userId: member.id } }), 0)
    assert.equal((await call(adminPath, "PATCH", adminCookie, { isAdmin: false })).status, 409)
    assert.equal((await call(rolePath, "PATCH", adminCookie, { isAdmin: true })).status, 200)
    assert.equal((await call("/api/auth/me", "GET", memberCookie)).status, 401)

    assert.equal((await call("/api/admin/settings", "PATCH", adminCookie, { mode: "CLOSED" })).status, 200)
    const returning = responseCookie(await signIn({ sub: identity.sub }), "telly_session")
    assert.ok(returning)
    assert.equal((await call("/api/admin/overview", "GET", returning)).status, 200)
    if (await prisma.user.count({ where: { isAdmin: true, oidcSubject: null } }) === 1) {
      assert.equal((await call(adminPath, "PATCH", returning, { isAdmin: false })).status, 409)
    }
    const invitee = { sub: "oidc-invitee", email: ssoInviteeEmail, email_verified: true }
    assertSsoError(await signIn(invitee), "closed")
    assert.equal((await call(rolePath, "PATCH", adminCookie, { isAdmin: false })).status, 200)
    assert.equal((await call("/api/admin/overview", "GET", returning)).status, 401)
    const demoted = responseCookie(await signIn(identity), "telly_session")
    assert.equal((await call("/api/admin/overview", "GET", demoted)).status, 403)

    assert.equal((await call("/api/admin/settings", "PATCH", adminCookie, { mode: "INVITE_ONLY" })).status, 200)
    assertSsoError(await signIn(invitee), "invite")
    const issued = await call("/api/admin/invitations", "POST", adminCookie, { email: ssoInviteeEmail })
    assert.equal(issued.status, 201)
    const { token, invitation } = await issued.json() as { token: string; invitation: { id: string } }
    assertSsoError(await signIn({ ...invitee, email: `wrong-${ssoInviteeEmail}` }, token), "invite")
    assert.ok(responseCookie(await signIn(invitee, token), "telly_session"))
    const stored = await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })
    assert.ok(stored.usedAt)
  })
})

test("administrators can require and issue a single-use email invitation", async () => {
  await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: { name: "Integration Admin", email: adminEmail, passwordHash: await bcrypt.hash(password, 4), isAdmin: true },
  })

  await withServer(async (origin) => {
    const login = await fetch(`${origin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: adminEmail, password }),
    })
    assert.equal(login.status, 200)
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0]
    assert.ok(cookie)

    const settings = await fetch(`${origin}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "INVITE_ONLY" }),
    })
    assert.equal(settings.status, 200)

    const blocked = await fetch(`${origin}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Invitee", email: inviteeEmail, password }),
    })
    assert.equal(blocked.status, 403)

    const issued = await fetch(`${origin}/api/admin/invitations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ email: inviteeEmail, expiresInDays: 7 }),
    })
    assert.equal(issued.status, 201)
    const invitation = await issued.json() as { token: string }
    assert.match(invitation.token, /^[a-f0-9]{64}$/)

    const registered = await fetch(`${origin}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Invitee", email: inviteeEmail, password, inviteToken: invitation.token }),
    })
    assert.equal(registered.status, 201)

    const storedInvitation = await prisma.invitation.findUniqueOrThrow({
      where: { tokenHash: createHash("sha256").update(invitation.token).digest("hex") },
    })
    assert.ok(storedInvitation.usedAt)
    assert.notEqual(storedInvitation.tokenHash, invitation.token)

    const reused = await fetch(`${origin}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Another Invitee", email: `other-${inviteeEmail}`, password, inviteToken: invitation.token }),
    })
    assert.equal(reused.status, 403)
  })
})

test("OIDC group policy controls admission and roles without replacing local administration", async () => {
  process.env.SSO_NAME = "Example Identity"
  process.env.OIDC_ADMIN_GROUPS = "telly-admins"
  process.env.OIDC_USER_GROUPS = "telly-users"
  process.env.OIDC_GROUPS_CLAIM = "groups"
  process.env.OIDC_GROUPS_SCOPE = ""
  const groupedModule = new URL("../src/server.js?group-mapping", import.meta.url)
  const { app: groupedApp } = await import(groupedModule.href) as typeof import("../src/server.js")
  await prisma.appSettings.update({ where: { id: "global" }, data: { registrationMode: "OPEN", setupComplete: true } })
  const groupAdmin = { sub: "group-admin", email: groupAdminEmail, email_verified: true }
  const groupMember = { sub: "group-member", email: groupMemberEmail, email_verified: true }
  const noAccess = { sub: "no-access", email: `denied-${suffix}@telly.test`, email_verified: true }
  const adminUrl = "/api/admin/overview"

  function get(origin: string, path: string, cookie = "") {
    return fetch(origin + path, { redirect: "manual", headers: { Cookie: cookie } })
  }

  async function signIn(origin: string, claims: Record<string, unknown>, userInfo?: Record<string, unknown>) {
    const start = await get(origin, "/api/auth/oidc/start")
    const auth = new URL(start.headers.get("location")!)
    assert.equal(auth.pathname, "/authorize")
    assert.equal(auth.searchParams.get("scope")?.split(" ").includes("groups"), origin === groupOriginForScopeCheck)
    const callback = provider.authorize(auth, claims, userInfo)
    return get(origin, callback.pathname + callback.search, responseCookie(start, "telly_oidc"))
  }

  function assertDenied(response: Response, reason: string) {
    assert.equal(new URL(response.headers.get("location")!).searchParams.get("sso"), reason)
    assert.equal(responseCookie(response, "telly_session"), "")
  }

  let groupOriginForScopeCheck: string
  await withServer(async (manualOrigin) => {
    const localLogin = await fetch(manualOrigin + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: adminEmail, password }),
    })
    const localCookie = responseCookie(localLogin, "telly_session")
    assert.ok(localCookie)
    const originalCookie = responseCookie(await signIn(manualOrigin, { sub: "oidc-member" }), "telly_session")
    assert.ok(originalCookie)

    await withServer(async (groupOrigin) => {
      groupOriginForScopeCheck = groupOrigin
      const setup = await (await get(groupOrigin, "/api/setup/status")).json() as { oidcEnabled: boolean; ssoName: string }
      assert.equal(setup.oidcEnabled, true)
      assert.equal(setup.ssoName, "Example Identity")
      assert.equal((await get(groupOrigin, adminUrl, localCookie)).status, 200)
      assert.equal((await get(groupOrigin, "/api/auth/me", originalCookie)).status, 401)

      assertDenied(await signIn(groupOrigin, { ...noAccess, groups: ["Telly-admins"], isAdmin: true }), "groups")
      assertDenied(await signIn(groupOrigin, { ...noAccess, groups: "telly-admins" }), "groups")
      assertDenied(await signIn(groupOrigin, noAccess, { sub: "another-subject", groups: ["telly-admins"] }), "groups")
      assert.equal(await prisma.user.count({ where: { email: noAccess.email } }), 0)

      const adminCookie = responseCookie(await signIn(groupOrigin, { ...groupAdmin, groups: ["telly-users", "telly-admins"] }), "telly_session")
      const memberCookie = responseCookie(await signIn(groupOrigin, { sub: groupMember.sub }, { ...groupMember, groups: ["telly-users"] }), "telly_session")
      assert.ok(adminCookie)
      assert.ok(memberCookie)
      assert.equal((await get(groupOrigin, adminUrl, adminCookie)).status, 200)
      assert.equal((await get(groupOrigin, adminUrl, memberCookie)).status, 403)
      const overview = await (await get(groupOrigin, adminUrl, localCookie)).json() as {
        users: Array<{ id: string; email: string; isAdmin: boolean; roleManaged: boolean }>
      }
      const member = overview.users.find((user) => user.email === groupMemberEmail)
      assert.equal(member?.roleManaged, true)
      assert.equal(member?.isAdmin, false)
      const override = await fetch(`${groupOrigin}/api/admin/users/${member?.id}/role`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: localCookie },
        body: JSON.stringify({ isAdmin: true }),
      })
      assert.equal(override.status, 409)

      const demoted = responseCookie(await signIn(groupOrigin, { ...groupAdmin, groups: ["telly-users"] }), "telly_session")
      assert.equal((await get(groupOrigin, adminUrl, adminCookie)).status, 401)
      assert.equal((await get(groupOrigin, adminUrl, demoted)).status, 403)
      assertDenied(await signIn(groupOrigin, { ...groupAdmin, groups: [] }), "groups")
      assert.equal((await get(groupOrigin, "/api/auth/me", demoted)).status, 401)

      const restored = responseCookie(await signIn(groupOrigin, { ...groupAdmin, groups: ["telly-admins"] }), "telly_session")
      assert.equal((await get(groupOrigin, adminUrl, restored)).status, 200)
      assert.equal((await get(manualOrigin, adminUrl, restored)).status, 401)
      const unmanaged = responseCookie(await signIn(manualOrigin, { sub: groupAdmin.sub }), "telly_session")
      assert.equal((await get(manualOrigin, adminUrl, unmanaged)).status, 403)
      assert.equal((await get(manualOrigin, "/api/auth/me", unmanaged)).status, 200)
    }, groupedApp)
  })
})
