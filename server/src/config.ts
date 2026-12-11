import { createHash } from "node:crypto"
import { z } from "zod"

const optionalSecret = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().min(20).optional()
)

const optionalEncryptionKey = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(32).optional()
)

const optionalBoolean = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.enum(["true", "false"]).transform((value) => value === "true").optional()
)

const optionalString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().optional()
)

const optionalUrl = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.url().optional()
)

const groupList = z.string().default("").transform((value) => (
  [...new Set(value.split(",").map((group) => group.trim()).filter(Boolean))].sort()
))

function isLoopback(url: URL) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
}

const configSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  WEB_ORIGIN: z.url().default("http://localhost:5173"),
  CALENDAR_PUBLIC_URL: optionalUrl,
  JWT_SECRET: z.string().min(32),
  SETTINGS_ENCRYPTION_KEY: optionalEncryptionKey,
  ADMIN_EMAILS: z.string().default(""),
  OIDC_ISSUER_URL: optionalUrl,
  OIDC_CLIENT_ID: optionalString,
  OIDC_CLIENT_SECRET: optionalString,
  SSO_NAME: optionalString.pipe(z.string().max(60).regex(/^[^\r\n]+$/).optional()),
  OIDC_ADMIN_GROUPS: groupList,
  OIDC_USER_GROUPS: groupList,
  OIDC_GROUPS_CLAIM: optionalString.pipe(z.string().min(1).max(256).optional()),
  OIDC_GROUPS_SCOPE: optionalString.pipe(z.string().regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/).optional()),
  OIDC_TOKEN_AUTH_METHOD: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.enum(["client_secret_basic", "client_secret_post"]).default("client_secret_basic")
  ),
  SMTP_ENABLED: optionalBoolean,
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
  SMTP_SECURE: optionalBoolean,
  SMTP_USERNAME: optionalString,
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM_NAME: optionalString,
  SMTP_FROM_EMAIL: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.email().optional()
  ),
  TMDB_ACCESS_TOKEN: optionalSecret,
  TMDB_API_BASE_URL: z.url().default("https://api.themoviedb.org/3"),
  TMDB_IMAGE_BASE_URL: z.url().default("https://image.tmdb.org/t/p"),
  TVMAZE_API_BASE_URL: z.url().default("https://api.tvmaze.com"),
  PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(30_000).default(8_000),
  PROVIDER_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  PROVIDER_SEARCH_CACHE_TTL_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(300_000),
  PROVIDER_REFRESH_INTERVAL_MS: z.coerce.number().int().min(0).max(604_800_000).default(21_600_000),
  PROVIDER_REFRESH_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
}).superRefine((value, context) => {
  if (value.SMTP_ENABLED && (!value.SMTP_HOST || !value.SMTP_FROM_EMAIL)) {
    context.addIssue({ code: "custom", path: ["SMTP_ENABLED"], message: "Enabled SMTP requires SMTP_HOST and SMTP_FROM_EMAIL" })
  }
  if (value.OIDC_ISSUER_URL || value.OIDC_CLIENT_ID || value.OIDC_CLIENT_SECRET) {
    if (!value.OIDC_ISSUER_URL || !value.OIDC_CLIENT_ID || !value.OIDC_CLIENT_SECRET) {
      context.addIssue({ code: "custom", path: ["OIDC_ISSUER_URL"], message: "OIDC requires an issuer URL, client ID, and client secret" })
      return
    }
    const issuer = new URL(value.OIDC_ISSUER_URL)
    const web = new URL(value.WEB_ORIGIN)
    const testIssuer = value.NODE_ENV === "test" && issuer.protocol === "http:" && isLoopback(issuer)
    if ((!testIssuer && issuer.protocol !== "https:") || issuer.username || issuer.password || issuer.search || issuer.hash) {
      context.addIssue({ code: "custom", path: ["OIDC_ISSUER_URL"], message: "Use an HTTPS OIDC issuer URL without credentials, a query, or a fragment" })
    }
    if ((web.protocol !== "https:" && !(web.protocol === "http:" && isLoopback(web))) ||
        web.username || web.password || web.pathname !== "/" || web.search || web.hash) {
      context.addIssue({ code: "custom", path: ["WEB_ORIGIN"], message: "Use the HTTPS application origin for OIDC, or HTTP on loopback for local development" })
    }
  }
})

export type EnvironmentSmtpSettings = {
  enabled: boolean
  host: string
  port: number
  secure: boolean
  username: string
  password: string
  fromName: string
  fromEmail: string
}

export type AppConfig = {
  nodeEnv: "development" | "test" | "production"
  port: number
  webOrigin: string
  calendarPublicUrl: string
  sessionCookieSecure: boolean
  jwtSecret: string
  settingsEncryptionKey: string
  adminEmails: string[]
  oidc?: {
    issuer: URL
    clientId: string
    clientSecret: string
    tokenAuthMethod: "client_secret_basic" | "client_secret_post"
    name: string
    groupMapping?: {
      adminGroups: string[]
      userGroups: string[]
      claim: string
      scope?: string
      policy: string
    }
  }
  smtpEnvironment?: EnvironmentSmtpSettings
  tmdbAccessToken?: string
  tmdbApiBaseUrl: string
  tmdbImageBaseUrl: string
  tvmazeApiBaseUrl: string
  providerTimeoutMs: number
  providerMaxRetries: number
  providerSearchCacheTtlMs: number
  providerRefreshIntervalMs: number
  providerRefreshBatchSize: number
}

export function parseConfig(environment: NodeJS.ProcessEnv): AppConfig {
  const parsed = configSchema.parse(environment)
  const mapping = {
    adminGroups: parsed.OIDC_ADMIN_GROUPS,
    userGroups: parsed.OIDC_USER_GROUPS,
    claim: parsed.OIDC_GROUPS_CLAIM ?? "groups",
    scope: parsed.OIDC_GROUPS_SCOPE,
  }
  const groupMapping = mapping.adminGroups.length || mapping.userGroups.length ? {
    ...mapping,
    policy: createHash("sha256").update(JSON.stringify([parsed.OIDC_ISSUER_URL, parsed.OIDC_CLIENT_ID, mapping])).digest("hex"),
  } : undefined
  const smtpEnvironment = parsed.SMTP_ENABLED === undefined ? undefined : {
    enabled: parsed.SMTP_ENABLED,
    host: parsed.SMTP_HOST ?? "",
    port: parsed.SMTP_PORT,
    secure: parsed.SMTP_SECURE ?? false,
    username: parsed.SMTP_USERNAME ?? "",
    password: parsed.SMTP_PASSWORD ?? "",
    fromName: parsed.SMTP_FROM_NAME ?? "Telly Tracker",
    fromEmail: parsed.SMTP_FROM_EMAIL ?? "",
  }

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    webOrigin: parsed.WEB_ORIGIN,
    calendarPublicUrl: (parsed.CALENDAR_PUBLIC_URL ?? parsed.WEB_ORIGIN).replace(/\/$/, ""),
    sessionCookieSecure: new URL(parsed.WEB_ORIGIN).protocol === "https:",
    jwtSecret: parsed.JWT_SECRET,
    settingsEncryptionKey: parsed.SETTINGS_ENCRYPTION_KEY ?? parsed.JWT_SECRET,
    adminEmails: parsed.ADMIN_EMAILS.split(",").map((email) => email.trim().toLowerCase()).filter(Boolean),
    oidc: parsed.OIDC_ISSUER_URL && parsed.OIDC_CLIENT_ID && parsed.OIDC_CLIENT_SECRET ? {
      issuer: new URL(parsed.OIDC_ISSUER_URL),
      clientId: parsed.OIDC_CLIENT_ID,
      clientSecret: parsed.OIDC_CLIENT_SECRET,
      tokenAuthMethod: parsed.OIDC_TOKEN_AUTH_METHOD,
      name: parsed.SSO_NAME ?? "SSO",
      groupMapping,
    } : undefined,
    smtpEnvironment,
    tmdbAccessToken: parsed.TMDB_ACCESS_TOKEN,
    tmdbApiBaseUrl: parsed.TMDB_API_BASE_URL.replace(/\/$/, ""),
    tmdbImageBaseUrl: parsed.TMDB_IMAGE_BASE_URL.replace(/\/$/, ""),
    tvmazeApiBaseUrl: parsed.TVMAZE_API_BASE_URL.replace(/\/$/, ""),
    providerTimeoutMs: parsed.PROVIDER_TIMEOUT_MS,
    providerMaxRetries: parsed.PROVIDER_MAX_RETRIES,
    providerSearchCacheTtlMs: parsed.PROVIDER_SEARCH_CACHE_TTL_MS,
    providerRefreshIntervalMs: parsed.PROVIDER_REFRESH_INTERVAL_MS,
    providerRefreshBatchSize: parsed.PROVIDER_REFRESH_BATCH_SIZE,
  }
}
