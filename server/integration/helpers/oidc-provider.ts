import { createHash, generateKeyPairSync, randomUUID } from "node:crypto"
import { createServer } from "node:http"
import jwt from "jsonwebtoken"

export const oidcClientId = "telly-integration-client"
export const oidcClientSecret = "telly-integration-secret"

export async function startOidcProvider() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const keyId = "integration-key"
  const codes = new Map<string, {
    redirectUri: string
    challenge: string
    claims: Record<string, unknown>
    userInfo?: Record<string, unknown>
  }>()
  const profiles = new Map<string, Record<string, unknown>>()
  let issuer = ""
  let browserClaims: Record<string, unknown> | undefined
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", issuer)
    const json = (data: unknown, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data))
    }
    if (url.pathname === "/.well-known/openid-configuration") {
      json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        userinfo_endpoint: `${issuer}/userinfo`,
        scopes_supported: ["openid", "email", "profile", "groups"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
      })
    } else if (url.pathname === "/jwks") {
      json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: keyId, alg: "RS256", use: "sig" }] })
    } else if (url.pathname === "/authorize" && browserClaims) {
      response.writeHead(303, { Location: authorize(url, browserClaims).href }).end()
    } else if (url.pathname === "/token") {
      let body = ""
      for await (const chunk of request) body += chunk
      const params = new URLSearchParams(body)
      const code = params.get("code") ?? ""
      const grant = codes.get(code)
      codes.delete(code)
      const clientAuth = decodeURIComponent(Buffer.from(request.headers.authorization?.replace(/^Basic /, "") ?? "", "base64").toString())
      const challenge = createHash("sha256").update(params.get("code_verifier") ?? "").digest("base64url")
      if (!grant || clientAuth !== `${oidcClientId}:${oidcClientSecret}` ||
          params.get("grant_type") !== "authorization_code" || params.get("redirect_uri") !== grant.redirectUri || challenge !== grant.challenge) {
        json({ error: "invalid_grant" }, 400)
        return
      }
      const idToken = jwt.sign({ iss: issuer, aud: oidcClientId, ...grant.claims }, privateKey, {
        algorithm: "RS256", keyid: keyId, expiresIn: 300,
      })
      const accessToken = randomUUID()
      profiles.set(accessToken, { sub: grant.claims.sub, ...grant.userInfo })
      json({ id_token: idToken, access_token: accessToken, token_type: "Bearer", expires_in: 300 })
    } else if (url.pathname === "/userinfo") {
      const profile = profiles.get(request.headers.authorization?.replace(/^Bearer /, "") ?? "")
      if (profile) json(profile)
      else json({ error: "invalid_token" }, 401)
    } else {
      json({ error: "not_found" }, 404)
    }
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("OIDC test provider did not bind to TCP")
  issuer = `http://127.0.0.1:${address.port}`

  function authorize(url: URL, claims: Record<string, unknown>, userInfo?: Record<string, unknown>) {
    const code = randomUUID()
    const redirectUri = url.searchParams.get("redirect_uri")!
    codes.set(code, {
      redirectUri,
      challenge: url.searchParams.get("code_challenge") ?? "",
      claims: { nonce: url.searchParams.get("nonce"), ...claims },
      userInfo,
    })
    const redirect = new URL(redirectUri)
    redirect.searchParams.set("state", url.searchParams.get("state") ?? "")
    redirect.searchParams.set("code", code)
    return redirect
  }

  return {
    issuer,
    authorize,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    setBrowserClaims: (claims: Record<string, unknown>) => { browserClaims = claims },
  }
}
