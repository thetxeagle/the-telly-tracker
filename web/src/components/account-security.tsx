import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { browserSupportsWebAuthn, startRegistration, type PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser"
import { CalendarDaysIcon, CheckIcon, CopyIcon, FingerprintIcon, KeyRoundIcon, LinkIcon, RefreshCwIcon, ShieldCheckIcon, ShieldOffIcon, SmartphoneIcon, Trash2Icon, UnlinkIcon } from "lucide-react"

import { LibraryBackup } from "@/components/library-backup"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from "@/components/ui/input-otp"
import { Switch } from "@/components/ui/switch"
import { api, ApiError } from "@/lib/api"
import type { ApplicationRefreshResult } from "@/lib/application-state"
import type { AccountSecurityStatus, TotpEnrollment } from "@/lib/types"

type ProtectedAction = "recovery" | "disable" | null
type AccountConfirmation =
  | { kind: "remove-passkey"; passkeyId: string }
  | { kind: "regenerate-calendar" | "disable-calendar" }

const confirmationCopy = {
  "remove-passkey": {
    title: "Remove this passkey?",
    description: "This device or security key will stop signing in to Telly Tracker. Your password and any other passkeys will still work.",
    action: "Remove passkey",
    pending: "Removing…",
    failure: "Could not remove the passkey",
    variant: "destructive",
  },
  "regenerate-calendar": {
    title: "Regenerate the calendar URL?",
    description: "The current URL will stop working immediately. Every calendar using it must subscribe again with the replacement URL.",
    action: "Regenerate URL",
    pending: "Updating…",
    failure: "Could not regenerate the calendar URL",
    variant: "default",
  },
  "disable-calendar": {
    title: "Disable the internet calendar?",
    description: "The current subscription URL will stop working immediately and calendar clients will no longer receive updates.",
    action: "Disable calendar",
    pending: "Updating…",
    failure: "Could not disable the internet calendar",
    variant: "destructive",
  },
} as const

export function AccountSecurity({ onRefreshDashboard }: { onRefreshDashboard: () => Promise<ApplicationRefreshResult> }) {
  const [status, setStatus] = useState<AccountSecurityStatus | null>(null)
  const [loadingStatus, setLoadingStatus] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const mounted = useRef(false)
  const statusRequest = useRef<AbortController | null>(null)
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null)
  const [confirmationCode, setConfirmationCode] = useState("")
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([])
  const [protectedAction, setProtectedAction] = useState<ProtectedAction>(null)
  const [confirmation, setConfirmation] = useState<AccountConfirmation | null>(null)
  const [confirmationError, setConfirmationError] = useState("")
  const [confirming, setConfirming] = useState(false)
  const confirmationPending = useRef(false)
  const confirmationOpener = useRef<HTMLButtonElement>(null)
  const confirmationCancel = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  const [copied, setCopied] = useState(false)
  const [calendarCopied, setCalendarCopied] = useState(false)
  const [savingPreferences, setSavingPreferences] = useState(false)
  const recoveryCodesTitleRef = useRef<HTMLHeadingElement>(null)
  const copy = confirmation && confirmationCopy[confirmation.kind]
  const passkeySupported = window.isSecureContext && browserSupportsWebAuthn()

  const fetchStatus = useCallback(() => {
    if (!mounted.current) return Promise.resolve(false)
    statusRequest.current?.abort()
    const controller = new AbortController()
    statusRequest.current = controller
    return api<AccountSecurityStatus>("/api/account/security", { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return false
        setStatus(result)
        setLoadError(null)
        return true
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return false
        if (caught instanceof ApiError && caught.status === 401) {
          setLoadError("Your session could not be verified. Retry to check it again.")
          void onRefreshDashboard()
        } else {
          setLoadError(caught instanceof ApiError ? caught.message : "Could not load Account settings.")
        }
        return false
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          statusRequest.current = null
          setLoadingStatus(false)
        }
      })
  }, [onRefreshDashboard])

  useEffect(() => {
    mounted.current = true
    void fetchStatus()
    return () => {
      mounted.current = false
      statusRequest.current?.abort()
      statusRequest.current = null
    }
  }, [fetchStatus])

  async function loadStatus() {
    if (!mounted.current) return false
    setLoadingStatus(true)
    return fetchStatus()
  }

  async function retryStatus() {
    if (statusRequest.current) return
    if (await loadStatus()) headingRef.current?.focus({ preventScroll: true })
  }

  async function startEnrollment() {
    setSubmitting(true)
    setError("")
    setMessage("")
    try {
      setEnrollment(await api<TotpEnrollment>("/api/account/totp/enrollment", { method: "POST" }))
      setConfirmationCode("")
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not start two-factor setup")
    } finally {
      setSubmitting(false)
    }
  }

  async function addPasskey() {
    setSubmitting(true)
    setError("")
    setMessage("")
    try {
      const ceremony = await api<{ options: PublicKeyCredentialCreationOptionsJSON; ceremonyToken: string }>("/api/account/passkeys/options", { method: "POST" })
      const credential = await startRegistration({ optionsJSON: ceremony.options })
      await api("/api/account/passkeys", {
        method: "POST",
        body: JSON.stringify({ ceremonyToken: ceremony.ceremonyToken, response: credential }),
      })
      await loadStatus()
      setMessage("Your passkey is ready for passwordless sign-in.")
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Passkey setup was cancelled or could not be completed")
    } finally {
      setSubmitting(false)
    }
  }

  async function confirmEnrollment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitting(true)
    setError("")
    try {
      const result = await api<{ recoveryCodes: string[] }>("/api/account/totp/confirm", {
        method: "POST",
        body: JSON.stringify({ code: confirmationCode }),
      })
      setRecoveryCodes(result.recoveryCodes)
      setCopied(false)
      setEnrollment(null)
      setConfirmationCode("")
      await loadStatus()
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not enable two-factor authentication")
    } finally {
      setSubmitting(false)
    }
  }

  async function runProtectedAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!protectedAction) return
    setSubmitting(true)
    setError("")
    setMessage("")
    const form = new FormData(event.currentTarget)
    const body = JSON.stringify({ password: form.get("password"), code: form.get("code") })
    try {
      if (protectedAction === "recovery") {
        const result = await api<{ recoveryCodes: string[] }>("/api/account/totp/recovery-codes", { method: "POST", body })
        setRecoveryCodes(result.recoveryCodes)
        setCopied(false)
        setMessage("Your previous recovery codes no longer work.")
      } else {
        await api("/api/account/totp", { method: "DELETE", body })
        setMessage("Two-factor authentication is disabled.")
      }
      setProtectedAction(null)
      await loadStatus()
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not update two-factor authentication")
    } finally {
      setSubmitting(false)
    }
  }

  async function copyRecoveryCodes() {
    await navigator.clipboard.writeText(recoveryCodes.join("\n"))
    setCopied(true)
  }

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    const currentPassword = String(form.get("currentPassword") ?? "")
    const newPassword = String(form.get("newPassword") ?? "")
    const confirmation = String(form.get("confirmation") ?? "")
    setError("")
    setMessage("")
    if (newPassword !== confirmation) {
      setError("New password and confirmation do not match")
      return
    }
    setSubmitting(true)
    try {
      await api("/api/account/password", {
        method: "PUT",
        body: JSON.stringify({ currentPassword, newPassword, code: String(form.get("code") ?? "") }),
      })
      formElement.reset()
      setMessage("Your password is changed. Other signed-in browsers must sign in again.")
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not change the password")
    } finally {
      setSubmitting(false)
    }
  }

  async function generateCalendarFeed() {
    setSubmitting(true)
    setError("")
    setMessage("")
    try {
      const result = await api<Pick<AccountSecurityStatus, "calendarFeed">>("/api/account/calendar", { method: "POST" })
      setStatus((current) => current ? { ...current, calendarFeed: result.calendarFeed } : current)
      setCalendarCopied(false)
      setMessage("Your private internet calendar is ready.")
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not create the internet calendar")
    } finally {
      setSubmitting(false)
    }
  }

  async function setNewestEpisodesFirst(enabled: boolean) {
    if (!status) return
    const previousSort = status.episodeSort
    const episodeSort = enabled ? "NEWEST_FIRST" : "SEASON_ASC"
    setSavingPreferences(true)
    setError("")
    setMessage("")
    setStatus((current) => current ? { ...current, episodeSort } : current)
    try {
      await api("/api/account/preferences", {
        method: "PATCH",
        body: JSON.stringify({ episodeSort }),
      })
      await onRefreshDashboard()
      setMessage("Your default episode order is updated.")
    } catch (caught) {
      setStatus((current) => current ? { ...current, episodeSort: previousSort } : current)
      setError(caught instanceof ApiError ? caught.message : "Could not update viewing preferences")
    } finally {
      setSavingPreferences(false)
    }
  }

  async function copyCalendarUrl() {
    if (!status?.calendarFeed.url) return
    try {
      await navigator.clipboard.writeText(status.calendarFeed.url)
      setCalendarCopied(true)
    } catch {
      setError("Could not copy the calendar URL. Select and copy it manually.")
    }
  }

  function subscribeToCalendar() {
    const url = status?.calendarFeed.url
    if (url) window.location.href = url.replace(/^https?:/, "webcal:")
  }

  function openConfirmation(action: AccountConfirmation, opener: HTMLButtonElement) {
    confirmationOpener.current = opener
    setConfirmationError("")
    setConfirmation(action)
  }

  async function confirmAccountAction() {
    if (!confirmation || confirmationPending.current) return
    confirmationPending.current = true
    setConfirming(true)
    setConfirmationError("")
    setError("")
    setMessage("")
    try {
      if (confirmation.kind === "remove-passkey") {
        await api(`/api/account/passkeys/${confirmation.passkeyId}`, { method: "DELETE" })
        setStatus((current) => current && {
          ...current,
          passkeys: current.passkeys.filter((passkey) => passkey.id !== confirmation.passkeyId),
        })
        await loadStatus()
        setMessage("The passkey was removed.")
      } else {
        if (confirmation.kind === "regenerate-calendar") {
          const result = await api<Pick<AccountSecurityStatus, "calendarFeed">>("/api/account/calendar", { method: "POST" })
          setStatus((current) => current && { ...current, calendarFeed: result.calendarFeed })
          setMessage("The old calendar URL no longer works. Subscribe again with the new URL.")
        } else {
          await api("/api/account/calendar", { method: "DELETE" })
          setStatus((current) => current && { ...current, calendarFeed: { enabled: false, url: null } })
          setMessage("Internet calendar access is disabled.")
        }
        setCalendarCopied(false)
      }
      setConfirmation(null)
    } catch (caught) {
      setConfirmationError(caught instanceof ApiError ? caught.message : confirmationCopy[confirmation.kind].failure)
    } finally {
      confirmationPending.current = false
      setConfirming(false)
    }
  }

  return (
    <section aria-labelledby="account-security-heading" className="account-security">
      <header className="view-heading account-security-heading">
        <div className="admin-heading-icon"><ShieldCheckIcon aria-hidden="true" /></div>
        <div><h1 ref={headingRef} id="account-security-heading" tabIndex={-1}>Account settings</h1><p>Manage viewing defaults, sign-in protection, calendar access, and library backups.</p></div>
      </header>

      {error ? <Alert variant="destructive"><AlertTitle>Account update failed</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      {message ? <Alert><CheckIcon /><AlertTitle>Account updated</AlertTitle><AlertDescription>{message}</AlertDescription></Alert> : null}

      {loadError ? (
        <Alert variant="destructive">
          <AlertTitle>Account settings unavailable</AlertTitle>
          <AlertDescription>{loadError}{status ? " Showing last known settings. Refresh before making changes." : ""}</AlertDescription>
          <AlertAction>
            <Button type="button" size="sm" variant="outline" disabled={loadingStatus} onClick={retryStatus}>
              {loadingStatus ? "Retrying…" : "Retry"}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {!status && loadingStatus && !loadError ? <p className="empty-copy" role="status">Loading Account settings…</p> : null}
      {status ? <fieldset className="contents" disabled={loadingStatus || Boolean(loadError)}>
      <Card className="security-card">
        <CardHeader>
          <CardTitle as="h2">Viewing preferences</CardTitle>
          <CardDescription>Choose how show pages open. You can still change the order for the title you are viewing.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field orientation="horizontal" data-disabled={savingPreferences}>
              <FieldContent>
                <FieldLabel htmlFor="newest-episodes-first">Newest episodes first</FieldLabel>
                <FieldDescription>Open episode guides with the latest air dates at the top instead of season one.</FieldDescription>
              </FieldContent>
              <Switch
                id="newest-episodes-first"
                checked={status.episodeSort === "NEWEST_FIRST"}
                onCheckedChange={setNewestEpisodesFirst}
                disabled={savingPreferences}
                aria-label="Use newest episodes first by default"
              />
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      {status.usesSso ? <Card className="security-card">
        <CardHeader>
          <CardTitle as="h2">Single sign-on</CardTitle>
          <CardDescription>Your sign-in provider manages your password, passkeys, and two-factor authentication.</CardDescription>
        </CardHeader>
      </Card> : <>
      <Card className="security-card password-card">
        <form onSubmit={changePassword} className="flex flex-col gap-(--card-spacing)">
          <input type="text" name="username" autoComplete="username" value={status.email} readOnly className="sr-only" tabIndex={-1} aria-hidden="true" />
          <CardHeader><CardTitle as="h2">Password</CardTitle><CardDescription>Change the password used to sign in. This signs out every other browser using your account.</CardDescription></CardHeader>
          <CardContent>
            <FieldGroup className="password-form">
              <Field><FieldLabel htmlFor="current-password">Current password</FieldLabel><Input id="current-password" name="currentPassword" type="password" autoComplete="current-password" minLength={8} maxLength={72} required /></Field>
              <Field><FieldLabel htmlFor="new-password">New password</FieldLabel><Input id="new-password" name="newPassword" type="password" autoComplete="new-password" minLength={8} maxLength={72} required /><FieldDescription>Use between 8 and 72 characters.</FieldDescription></Field>
              <Field><FieldLabel htmlFor="confirm-password">Confirm new password</FieldLabel><Input id="confirm-password" name="confirmation" type="password" autoComplete="new-password" minLength={8} maxLength={72} required /></Field>
              {status.totpEnabled ? <Field><FieldLabel htmlFor="password-factor">Authenticator or recovery code</FieldLabel><Input id="password-factor" name="code" autoComplete="one-time-code" required /><FieldDescription>A recovery code is consumed when used.</FieldDescription></Field> : null}
            </FieldGroup>
          </CardContent>
          <CardFooter className="security-actions"><Button type="submit" disabled={submitting}><KeyRoundIcon data-icon="inline-start" />{submitting ? "Changing…" : "Change password"}</Button></CardFooter>
        </form>
      </Card>

      <Card className="security-card">
        <CardHeader>
          <div className="security-card-title-row">
            <div><CardTitle as="h2">Passkeys</CardTitle><CardDescription>Sign in with your fingerprint, face, device PIN, or security key instead of entering your password and authenticator code.</CardDescription></div>
            <Badge variant={status.passkeys.length ? "default" : "outline"}>{status.passkeys.length ? `${status.passkeys.length} registered` : "None registered"}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {status.passkeys.length ? (
            <div className="passkey-list">
              {status.passkeys.map((passkey, index) => <div className="passkey-item" key={passkey.id}>
                <div className="security-status-mark"><FingerprintIcon aria-hidden="true" /></div>
                <div>
                  <h3>Passkey {status.passkeys.length - index}</h3>
                  <p>Added {new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(passkey.createdAt))}{passkey.lastUsedAt ? ` · Last used ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(passkey.lastUsedAt))}` : " · Not used yet"}</p>
                </div>
                <Badge variant="outline">{passkey.deviceType === "multiDevice" || passkey.backedUp ? "Synced" : "This device"}</Badge>
                <Button type="button" size="icon" variant="ghost" aria-label={`Remove passkey ${status.passkeys.length - index}`} disabled={submitting} onClick={(event) => openConfirmation({ kind: "remove-passkey", passkeyId: passkey.id }, event.currentTarget)}><Trash2Icon /></Button>
              </div>)}
            </div>
          ) : (
            <div className="security-empty-state">
              <div className="security-status-mark"><FingerprintIcon aria-hidden="true" /></div>
              <div><h3>Use a safer, faster sign-in</h3><p>A passkey is protected by your device and resists phishing. Your password remains available as a fallback.</p></div>
            </div>
          )}
          {!passkeySupported ? <p className="passkey-unavailable">Passkeys require a supported browser and a secure HTTPS connection.</p> : null}
        </CardContent>
        <CardFooter className="security-actions"><Button onClick={addPasskey} disabled={submitting || !passkeySupported}><FingerprintIcon data-icon="inline-start" />{submitting ? "Waiting for device…" : "Add a passkey"}</Button></CardFooter>
      </Card>

      <Card className="security-card">
        <CardHeader>
          <div className="security-card-title-row">
            <div><CardTitle as="h2">Authenticator app</CardTitle><CardDescription>Use any standards-based TOTP app such as 1Password, Aegis, Authy, or Google Authenticator.</CardDescription></div>
            <Badge variant={status.totpEnabled ? "default" : "outline"}>{status.totpEnabled ? "Enabled" : "Not enabled"}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {status.totpEnabled ? (
            <div className="security-enabled-grid">
              <div className="security-status-mark"><ShieldCheckIcon aria-hidden="true" /></div>
              <div><h3>Two-factor authentication is active</h3><p>Enabled {status.totpEnabledAt ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(status.totpEnabledAt)) : "for this account"}.</p></div>
              <div className="security-recovery-count"><strong>{status.recoveryCodesRemaining}</strong><span>recovery codes remaining</span></div>
            </div>
          ) : enrollment ? (
            <form onSubmit={confirmEnrollment} className="totp-enrollment">
              <div className="totp-setup-copy">
                <p className="security-step"><span>1</span> Scan this QR code with your authenticator app.</p>
                <img src={enrollment.qrCodeDataUrl} alt="Telly Tracker authenticator QR code" />
                <p className="manual-secret-label">Can’t scan it? Enter this key manually:</p>
                <code className="manual-secret">{enrollment.secret}</code>
              </div>
              <div className="totp-confirmation">
                <p className="security-step"><span>2</span> Enter the current 6-digit code to verify setup.</p>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="totp-confirmation-code">Authenticator code</FieldLabel>
                    <InputOTP id="totp-confirmation-code" value={confirmationCode} onChange={setConfirmationCode} maxLength={6} inputMode="numeric" autoComplete="one-time-code" required>
                      <InputOTPGroup><InputOTPSlot index={0} /><InputOTPSlot index={1} /><InputOTPSlot index={2} /></InputOTPGroup>
                      <InputOTPSeparator />
                      <InputOTPGroup><InputOTPSlot index={3} /><InputOTPSlot index={4} /><InputOTPSlot index={5} /></InputOTPGroup>
                    </InputOTP>
                    <FieldDescription>The setup expires after 10 minutes.</FieldDescription>
                  </Field>
                  <Button type="submit" disabled={submitting || confirmationCode.length !== 6}><SmartphoneIcon data-icon="inline-start" />{submitting ? "Verifying…" : "Verify and enable"}</Button>
                  <Button type="button" variant="ghost" onClick={() => { setEnrollment(null); setError("") }}>Cancel setup</Button>
                </FieldGroup>
              </div>
            </form>
          ) : (
            <div className="security-empty-state">
              <div className="security-status-mark"><KeyRoundIcon aria-hidden="true" /></div>
              <div><h3>Add a second sign-in step</h3><p>Your password stays the first factor. A rotating code from your phone becomes the second.</p></div>
            </div>
          )}
        </CardContent>
        {!enrollment ? <CardFooter className="security-actions">
          {status.totpEnabled ? <>
            <Button variant="outline" onClick={() => { setProtectedAction("recovery"); setError("") }}><RefreshCwIcon data-icon="inline-start" />Replace recovery codes</Button>
            <Button variant="destructive" onClick={() => { setProtectedAction("disable"); setError("") }}><ShieldOffIcon data-icon="inline-start" />Disable 2FA</Button>
          </> : <Button onClick={startEnrollment} disabled={submitting}><SmartphoneIcon data-icon="inline-start" />{submitting ? "Preparing…" : "Set up authenticator"}</Button>}
        </CardFooter> : null}
      </Card>

      </>}

      <Card className="security-card calendar-feed-card">
        <CardHeader>
          <div className="security-card-title-row">
            <div><CardTitle as="h2">Internet calendar</CardTitle><CardDescription>Subscribe to future episodes and movie releases from Apple Calendar, Outlook, Thunderbird, or another ICS-compatible calendar.</CardDescription></div>
            <Badge variant={status.calendarFeed.enabled ? "default" : "outline"}>{status.calendarFeed.enabled ? "Active" : "Not enabled"}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {status.calendarFeed.enabled && status.calendarFeed.url ? (
            <div className="calendar-feed-panel">
              <div className="security-status-mark"><CalendarDaysIcon aria-hidden="true" /></div>
              <div className="calendar-feed-copy">
                <h3>Your private subscription URL</h3>
                <p>Anyone with this URL can see future release dates from your library. Keep it private.</p>
                <Input aria-label="Internet calendar subscription URL" type="password" value={status.calendarFeed.url} readOnly onFocus={(event) => event.currentTarget.select()} />
              </div>
            </div>
          ) : (
            <div className="security-empty-state">
              <div className="security-status-mark"><CalendarDaysIcon aria-hidden="true" /></div>
              <div><h3>Put release dates on your calendar</h3><p>The feed updates as tracked episode schedules and movie release dates change. It does not include watched history.</p></div>
            </div>
          )}
        </CardContent>
        <CardFooter className="security-actions calendar-feed-actions">
          {status.calendarFeed.enabled && status.calendarFeed.url ? <>
            <Button onClick={subscribeToCalendar}><LinkIcon data-icon="inline-start" />Subscribe</Button>
            <Button variant="outline" onClick={copyCalendarUrl}>{calendarCopied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}{calendarCopied ? "Copied" : "Copy URL"}</Button>
            <Button variant="outline" disabled={submitting} onClick={(event) => openConfirmation({ kind: "regenerate-calendar" }, event.currentTarget)}><RefreshCwIcon data-icon="inline-start" />Regenerate URL</Button>
            <Button variant="destructive" disabled={submitting} onClick={(event) => openConfirmation({ kind: "disable-calendar" }, event.currentTarget)}><UnlinkIcon data-icon="inline-start" />Disable</Button>
          </> : <Button onClick={generateCalendarFeed} disabled={submitting}><CalendarDaysIcon data-icon="inline-start" />{submitting ? "Creating…" : "Create calendar feed"}</Button>}
        </CardFooter>
      </Card>

      </fieldset> : null}

      <LibraryBackup onRestored={onRefreshDashboard} />

      <Dialog open={Boolean(protectedAction)} onOpenChange={(open) => { if (!open) setProtectedAction(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{protectedAction === "disable" ? "Disable two-factor authentication?" : "Replace recovery codes"}</DialogTitle>
            <DialogDescription>{protectedAction === "disable" ? "Future sign-ins will require only your password. Confirm with both factors first." : "Every existing recovery code will stop working. Confirm with your password and a current code."}</DialogDescription>
          </DialogHeader>
          <form onSubmit={runProtectedAction}>
            <FieldGroup>
              <Field><FieldLabel htmlFor="security-password">Password</FieldLabel><Input id="security-password" name="password" type="password" autoComplete="current-password" minLength={8} required /></Field>
              <Field><FieldLabel htmlFor="security-code">Authenticator or recovery code</FieldLabel><Input id="security-code" name="code" autoComplete="one-time-code" required /><FieldDescription>A recovery code is consumed when used.</FieldDescription></Field>
              <Field data-invalid={Boolean(error)}><FieldError>{error}</FieldError></Field>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setProtectedAction(null)}>Cancel</Button>
                <Button type="submit" variant={protectedAction === "disable" ? "destructive" : "default"} disabled={submitting}>{submitting ? "Confirming…" : protectedAction === "disable" ? "Disable 2FA" : "Replace codes"}</Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirmation)} onOpenChange={(open, details) => {
        if (open) return
        if (confirmationPending.current) details.cancel()
        else setConfirmation(null)
      }}>
        <DialogContent
          initialFocus={confirmationCancel}
          finalFocus={() => confirmationOpener.current?.isConnected ? confirmationOpener.current : headingRef.current}
          showCloseButton={!confirming}
        >
          <DialogHeader>
            <DialogTitle>{copy?.title}</DialogTitle>
            <DialogDescription>{copy?.description}</DialogDescription>
          </DialogHeader>
          {confirmationError ? (
            <Alert variant="destructive">
              <AlertTitle>{copy?.failure}</AlertTitle>
              <AlertDescription>{confirmationError}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button ref={confirmationCancel} type="button" variant="outline" disabled={confirming} onClick={() => {
              if (!confirmationPending.current) setConfirmation(null)
            }}>Cancel</Button>
            <Button type="button" variant={copy?.variant} disabled={confirming} onClick={confirmAccountAction}>
              {confirming ? copy?.pending : copy?.action}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={recoveryCodes.length > 0} onOpenChange={(open) => { if (!open) setRecoveryCodes([]) }}>
        <DialogContent className="sm:max-w-lg" initialFocus={recoveryCodesTitleRef}>
          <DialogHeader>
            <DialogTitle ref={recoveryCodesTitleRef} tabIndex={-1}>Save your recovery codes</DialogTitle>
            <DialogDescription>Each code works once if you lose access to your authenticator. They will not be shown again.</DialogDescription>
          </DialogHeader>
          <div className="recovery-code-grid" aria-label="Recovery codes">
            {recoveryCodes.map((code) => <code key={code}>{code}</code>)}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={copyRecoveryCodes}>{copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}{copied ? "Copied" : "Copy all"}</Button>
            <Button type="button" onClick={() => setRecoveryCodes([])}>I saved them</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
