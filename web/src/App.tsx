import { useCallback, useEffect, useRef, useState } from "react"
import { ServerCrashIcon } from "lucide-react"

import { AuthScreen } from "@/components/auth-screen"
import { Dashboard } from "@/components/dashboard"
import { FirstRunSetup } from "@/components/first-run-setup"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { api } from "@/lib/api"
import { resolveApplicationResults, type ApplicationRefreshResult, type ApplicationSnapshot } from "@/lib/application-state"
import type { DashboardData, SetupStatus } from "@/lib/types"

async function fetchApplication() {
  return Promise.allSettled([
    api<SetupStatus>("/api/setup/status"),
    api<DashboardData>("/api/dashboard"),
  ])
}

export function App() {
  const initialApplication: ApplicationSnapshot = {
    dashboard: null,
    setup: null,
    error: null,
    staleMessage: null,
  }
  const [application, setApplication] = useState<ApplicationSnapshot>(initialApplication)
  const applicationRef = useRef(initialApplication)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [focusSignIn, setFocusSignIn] = useState(false)
  const [refreshSession, setRefreshSession] = useState(0)
  const refreshSessionRef = useRef(refreshSession)
  const latestRefresh = useRef<Promise<ApplicationRefreshResult> | null>(null)

  const endSession = useCallback((snapshot: ApplicationSnapshot) => {
    latestRefresh.current = null
    refreshSessionRef.current += 1
    setRefreshSession(refreshSessionRef.current)
    applicationRef.current = snapshot
    setApplication(snapshot)
    setRefreshing(false)
  }, [])

  const refreshApplication = useCallback(async (session: number): Promise<ApplicationRefreshResult> => {
    if (session !== refreshSessionRef.current) return { status: "unauthorized" }
    setRefreshing(true)

    const request = fetchApplication().then(async (results): Promise<ApplicationRefreshResult> => {
      if (session !== refreshSessionRef.current || !latestRefresh.current) return { status: "unauthorized" }
      // A later read started after this caller's write. Use its outcome for reconciliation.
      if (latestRefresh.current !== request) {
        const result = await latestRefresh.current
        return session === refreshSessionRef.current ? result : { status: "unauthorized" }
      }

      const transition = resolveApplicationResults(applicationRef.current, results)
      setLoading(false)
      if (transition.result.status === "unauthorized") {
        endSession(transition.snapshot)
        return transition.result
      }
      applicationRef.current = transition.snapshot
      setApplication(transition.snapshot)
      setRefreshing(false)
      return transition.result
    })
    latestRefresh.current = request
    return request
  }, [endSession])

  const loadApplication = useCallback(() => refreshApplication(refreshSession), [refreshApplication, refreshSession])

  useEffect(() => {
    void refreshApplication(refreshSessionRef.current)
    return () => { latestRefresh.current = null }
  }, [refreshApplication])

  if (loading) {
    return <main className="app-loading"><div className="loading-mark" aria-label="Loading Telly Tracker">T</div></main>
  }

  if (application.error) {
    return <ServiceUnavailableScreen message={application.error} retrying={refreshing} onRetry={loadApplication} />
  }

  if (application.setup?.requiresOwner) {
    return <FirstRunSetup requiresOwner smtp={application.setup.smtp} onComplete={async () => { await loadApplication() }} />
  }

  if (!application.dashboard) {
    return <AuthScreen oidcEnabled={Boolean(application.setup?.oidcEnabled)} ssoName={application.setup?.ssoName ?? "SSO"} focusOnMount={focusSignIn} onAuthenticated={async () => {
      setFocusSignIn(false)
      await loadApplication()
    }} />
  }

  if (application.setup && !application.setup.setupComplete && application.dashboard.user.isAdmin) {
    return <FirstRunSetup requiresOwner={false} smtp={application.setup.smtp} onComplete={async () => { await loadApplication() }} />
  }

  return (
    <Dashboard
      data={application.dashboard}
      onRefresh={loadApplication}
      onLogout={() => {
        if (refreshSession === refreshSessionRef.current) {
          setFocusSignIn(true)
          endSession({ ...applicationRef.current, dashboard: null, staleMessage: null })
        }
      }}
      refreshMessage={application.staleMessage}
      refreshing={refreshing}
    />
  )
}

function ServiceUnavailableScreen({ message, retrying, onRetry }: {
  message: string
  retrying: boolean
  onRetry: () => Promise<ApplicationRefreshResult>
}) {
  return (
    <main className="auth-shell">
      <section className="auth-intro">
        <a className="brand brand-large" href="/" aria-label="Telly Tracker home">
          <img className="brand-logo" src="/telly-tracker-logo.svg" alt="" />
        </a>
        <h1>Signal lost.<br />Your account is still here.</h1>
        <p>Telly Tracker could not reach the service. Nothing has been signed out or changed.</p>
      </section>
      <Card className="auth-card">
        <CardHeader>
          <a className="auth-mobile-brand" href="/" aria-label="Telly Tracker home"><img src="/telly-tracker-logo.svg" alt="" /></a>
          <CardTitle>Service unavailable</CardTitle>
          <CardDescription>Retry the connection without reloading the page.</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <ServerCrashIcon aria-hidden="true" />
            <AlertTitle>Dashboard unavailable</AlertTitle>
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter>
          <Button type="button" disabled={retrying} onClick={() => { void onRetry() }}>
            {retrying ? "Retrying…" : "Retry"}
          </Button>
        </CardFooter>
      </Card>
    </main>
  )
}

export default App
