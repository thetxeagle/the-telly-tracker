import assert from "node:assert/strict"
import test from "node:test"
import { z } from "zod"
import { parseConfig } from "./config.js"

const baseEnvironment = {
  JWT_SECRET: "a-secure-test-secret-with-32-characters",
}

test("parseConfig applies provider defaults and treats a blank TMDB token as absent", () => {
  const config = parseConfig({ ...baseEnvironment, TMDB_ACCESS_TOKEN: "" })

  assert.equal(config.tmdbAccessToken, undefined)
  assert.equal(config.tmdbApiBaseUrl, "https://api.themoviedb.org/3")
  assert.equal(config.tvmazeApiBaseUrl, "https://api.tvmaze.com")
  assert.equal(config.sessionCookieSecure, false)
  assert.equal(config.calendarPublicUrl, "http://localhost:5173")
  assert.equal(config.settingsEncryptionKey, baseEnvironment.JWT_SECRET)
  assert.deepEqual(config.adminEmails, [])
  assert.equal(config.smtpEnvironment, undefined)
  assert.equal(config.providerTimeoutMs, 8_000)
  assert.equal(config.providerMaxRetries, 2)
  assert.equal(config.providerSearchCacheTtlMs, 300_000)
  assert.equal(config.providerRefreshIntervalMs, 21_600_000)
  assert.equal(config.providerRefreshBatchSize, 25)
})

test("parseConfig accepts deployment-managed SMTP settings", () => {
  const config = parseConfig({
    ...baseEnvironment,
    SMTP_ENABLED: "true",
    SMTP_HOST: "smtp.example.com",
    SMTP_PORT: "465",
    SMTP_SECURE: "true",
    SMTP_USERNAME: "mailer",
    SMTP_PASSWORD: "secret",
    SMTP_FROM_NAME: "Telly Tracker",
    SMTP_FROM_EMAIL: "telly@example.com",
  })

  assert.deepEqual(config.smtpEnvironment, {
    enabled: true,
    host: "smtp.example.com",
    port: 465,
    secure: true,
    username: "mailer",
    password: "secret",
    fromName: "Telly Tracker",
    fromEmail: "telly@example.com",
  })
})

test("parseConfig normalizes bootstrap administrator emails", () => {
  const config = parseConfig({ ...baseEnvironment, ADMIN_EMAILS: " Eagle@Example.com, admin@example.com ,," })

  assert.deepEqual(config.adminEmails, ["eagle@example.com", "admin@example.com"])
})

test("parseConfig accepts a dedicated settings encryption key", () => {
  const settingsEncryptionKey = "a-separate-settings-encryption-key-123"
  const config = parseConfig({ ...baseEnvironment, SETTINGS_ENCRYPTION_KEY: settingsEncryptionKey })

  assert.equal(config.settingsEncryptionKey, settingsEncryptionKey)
})

test("parseConfig coerces numeric settings and removes trailing provider slashes", () => {
  const config = parseConfig({
    ...baseEnvironment,
    PORT: "4100",
    PROVIDER_TIMEOUT_MS: "5000",
    PROVIDER_MAX_RETRIES: "3",
    PROVIDER_SEARCH_CACHE_TTL_MS: "60000",
    PROVIDER_REFRESH_INTERVAL_MS: "0",
    PROVIDER_REFRESH_BATCH_SIZE: "10",
    TMDB_API_BASE_URL: "https://tmdb.example.test/3/",
  })

  assert.equal(config.port, 4100)
  assert.equal(config.providerTimeoutMs, 5_000)
  assert.equal(config.providerMaxRetries, 3)
  assert.equal(config.providerSearchCacheTtlMs, 60_000)
  assert.equal(config.providerRefreshIntervalMs, 0)
  assert.equal(config.providerRefreshBatchSize, 10)
  assert.equal(config.tmdbApiBaseUrl, "https://tmdb.example.test/3")
})

test("parseConfig derives session-cookie security from the browser origin", () => {
  const httpConfig = parseConfig({
    ...baseEnvironment,
    NODE_ENV: "production",
    WEB_ORIGIN: "http://telly.example.test:7234",
  })
  const httpsConfig = parseConfig({
    ...baseEnvironment,
    NODE_ENV: "production",
    WEB_ORIGIN: "https://telly.example.test",
  })

  assert.equal(httpConfig.sessionCookieSecure, false)
  assert.equal(httpsConfig.sessionCookieSecure, true)
})

test("parseConfig accepts a separate public calendar URL and treats a blank override as absent", () => {
  const config = parseConfig({
    ...baseEnvironment,
    WEB_ORIGIN: "http://telly.example.test:7234",
    CALENDAR_PUBLIC_URL: "https://telly.example.com/",
  })

  assert.equal(config.webOrigin, "http://telly.example.test:7234")
  assert.equal(config.calendarPublicUrl, "https://telly.example.com")
  assert.equal(config.sessionCookieSecure, false)
  assert.equal(parseConfig({ ...baseEnvironment, CALENDAR_PUBLIC_URL: "" }).calendarPublicUrl, "http://localhost:5173")
})

test("parseConfig rejects weak secrets and invalid provider URLs", () => {
  assert.throws(() => parseConfig({ JWT_SECRET: "too-short" }), z.ZodError)
  assert.throws(
    () => parseConfig({ ...baseEnvironment, TVMAZE_API_BASE_URL: "not-a-url" }),
    z.ZodError
  )
  assert.throws(() => parseConfig({ ...baseEnvironment, CALENDAR_PUBLIC_URL: "not-a-url" }), z.ZodError)
  assert.throws(() => parseConfig({ ...baseEnvironment, SMTP_ENABLED: "true" }), z.ZodError)
})

test("OIDC is optional and requires a complete HTTPS provider configuration", () => {
  const oidcEnvironment = {
    ...baseEnvironment,
    OIDC_ISSUER_URL: "https://id.example.test/realms/telly",
    OIDC_CLIENT_ID: "telly-client",
    OIDC_CLIENT_SECRET: "test-client-secret",
  }
  assert.equal(parseConfig({ ...baseEnvironment, OIDC_ISSUER_URL: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: "" }).oidc, undefined)
  assert.equal(parseConfig(oidcEnvironment).oidc?.issuer.href, oidcEnvironment.OIDC_ISSUER_URL)
  assert.equal(parseConfig(oidcEnvironment).oidc?.tokenAuthMethod, "client_secret_basic")
  assert.equal(parseConfig({ ...oidcEnvironment, OIDC_TOKEN_AUTH_METHOD: "client_secret_post" }).oidc?.tokenAuthMethod, "client_secret_post")
  assert.throws(() => parseConfig({ ...oidcEnvironment, OIDC_CLIENT_SECRET: "" }), z.ZodError)
  assert.throws(() => parseConfig({ ...oidcEnvironment, OIDC_ISSUER_URL: "http://127.0.0.1:3000" }), z.ZodError)
  assert.throws(() => parseConfig({ ...oidcEnvironment, WEB_ORIGIN: "http://telly.example.test" }), z.ZodError)
})

test("OIDC group settings normalize group lists and keep the display name out of authorization", () => {
  const environment = {
    ...baseEnvironment,
    OIDC_ISSUER_URL: "https://id.example.test",
    OIDC_CLIENT_ID: "telly-client",
    OIDC_CLIENT_SECRET: "test-client-secret",
    OIDC_ADMIN_GROUPS: " owners, Admin ,owners  ",
    OIDC_USER_GROUPS: "members",
    OIDC_GROUPS_CLAIM: "roles",
    OIDC_GROUPS_SCOPE: "roles",
  }
  const oidc = parseConfig(environment).oidc
  assert.equal(oidc?.name, "SSO")
  assert.deepEqual(oidc?.groupMapping?.adminGroups, ["Admin", "owners"])
  assert.deepEqual(oidc?.groupMapping?.userGroups, ["members"])
  assert.equal(oidc?.groupMapping?.claim, "roles")
  assert.equal(oidc?.groupMapping?.scope, "roles")
  const renamed = parseConfig({ ...environment, SSO_NAME: " Example Identity ", OIDC_ADMIN_GROUPS: "Admin,owners" }).oidc
  assert.equal(renamed?.name, "Example Identity")
  assert.equal(renamed?.groupMapping?.policy, oidc?.groupMapping?.policy)
  assert.notEqual(parseConfig({ ...environment, OIDC_USER_GROUPS: "viewers" }).oidc?.groupMapping?.policy, oidc?.groupMapping?.policy)
  assert.equal(parseConfig({ ...environment, OIDC_ADMIN_GROUPS: " , ", OIDC_USER_GROUPS: "" }).oidc?.groupMapping, undefined)
})
