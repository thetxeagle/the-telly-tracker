import { useRef, useState, type FormEvent } from "react"
import { DownloadIcon, UploadIcon } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { api, ApiError } from "@/lib/api"
import type { ApplicationRefreshResult } from "@/lib/application-state"

type RestoreResult = { titlesAdded: number; episodeRecordsAdded: number }
const backupPath = "/api/library/backup"

export function LibraryBackup({ onRestored }: { onRestored: () => Promise<ApplicationRefreshResult> }) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState<"download" | "restore" | null>(null)
  const [feedback, setFeedback] = useState<{ error?: string; message?: string }>({})

  async function downloadBackup() {
    if (busy) return
    setBusy("download")
    setFeedback({})
    try {
      const backup = await api<{ exportedAt: string }>(backupPath)
      const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: "application/json" }))
      const link = document.createElement("a")
      link.href = url
      link.download = `telly-library-${backup.exportedAt.slice(0, 10)}.json`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
      setFeedback({ message: "Library backup downloaded." })
    } catch (error) {
      setFeedback({ error: error instanceof ApiError ? error.message : "Could not download the library backup." })
    } finally {
      setBusy(null)
    }
  }

  async function restoreBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || busy) return
    if (file.size > 16 * 1024 * 1024) {
      setFeedback({ error: "Choose a backup file of 16 MB or less." })
      return
    }
    setBusy("restore")
    setFeedback({})
    let restored: RestoreResult
    try {
      restored = await api<RestoreResult>(backupPath, { method: "POST", body: file })
    } catch (error) {
      setFeedback({ error: error instanceof ApiError ? error.message : "Could not restore the library backup. You can retry safely." })
      setBusy(null)
      return
    }

    if (fileInput.current) fileInput.current.value = ""
    setFile(null)
    const { titlesAdded, episodeRecordsAdded } = restored
    const message = titlesAdded || episodeRecordsAdded
      ? `Restored ${titlesAdded} ${titlesAdded === 1 ? "title" : "titles"} and ${episodeRecordsAdded} episode ${episodeRecordsAdded === 1 ? "record" : "records"}.`
      : "Your library already contains everything in this backup."
    const refresh = await onRestored().catch(() => null)
    setFeedback({ message: refresh?.status === "fresh" ? message : `${message} Refresh the page to see your updated library.` })
    setBusy(null)
  }

  return (
    <Card className="security-card mt-6" aria-labelledby="library-backup-heading">
      <CardHeader>
        <CardTitle as="h2" id="library-backup-heading">Library backup</CardTitle>
        <CardDescription>Download your tracked titles, favorites, and watch history as a JSON file.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <Button type="button" variant="outline" className="w-fit max-w-full" onClick={downloadBackup} disabled={Boolean(busy)}>
          <DownloadIcon data-icon="inline-start" />
          {busy === "download" ? "Downloading…" : "Download backup"}
        </Button>
        <form onSubmit={restoreBackup} className="grid gap-3 border-t border-border pt-6">
          <Field className="max-w-md">
            <FieldLabel htmlFor="library-backup-file">Backup file</FieldLabel>
            <Input
              id="library-backup-file"
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              aria-describedby="library-backup-help"
              disabled={Boolean(busy)}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null)
                setFeedback({})
              }}
            />
            <FieldDescription id="library-backup-help">Choose a Telly Tracker backup. Restore adds missing titles and episode history and keeps your current progress.</FieldDescription>
          </Field>
          <Button type="submit" className="w-fit max-w-full" disabled={!file || Boolean(busy)}>
            <UploadIcon data-icon="inline-start" />
            {busy === "restore" ? "Restoring…" : "Restore backup"}
          </Button>
        </form>
        {feedback.error ? <Alert variant="destructive"><AlertDescription>{feedback.error}</AlertDescription></Alert> : null}
        {feedback.message ? <Alert role="status"><AlertDescription>{feedback.message}</AlertDescription></Alert> : null}
      </CardContent>
    </Card>
  )
}
