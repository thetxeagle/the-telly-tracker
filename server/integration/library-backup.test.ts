import assert from "node:assert/strict"
import type { Server } from "node:http"
import test from "node:test"
import { PrismaClient } from "@prisma/client"
import bcrypt from "bcryptjs"

process.env.JWT_SECRET = "backup-integration-secret-at-least-32-characters"
process.env.NODE_ENV = "test"
process.env.TMDB_ACCESS_TOKEN = ""

const { app } = await import("../src/server.js")
const prisma = new PrismaClient()
const suffix = `${Date.now()}-${process.pid}`
const password = "backup-integration-password"
const email = (role: string) => `backup-${role}-${suffix}@telly.test`
const showSource = `backup-test-show:${suffix}`
const movieSource = `backup-test-movie:${suffix}`
const date = new Date("2020-01-07T04:00:00.000Z")

test.after(async () => {
  await prisma.user.deleteMany({ where: { email: { in: [email("source"), email("target")] } } })
  await prisma.media.deleteMany({ where: { sourceId: { in: [showSource, movieSource] } } })
  await prisma.$disconnect()
})

test("library backups are portable, account-scoped, and merge safely with newer progress", async () => {
  const passwordHash = await bcrypt.hash(password, 4)
  const [source, target] = await Promise.all(["source", "target"].map((role) => prisma.user.create({
    data: { email: email(role), name: role, passwordHash },
  })))
  const show = await prisma.media.create({
    data: {
      sourceId: showSource, type: "SHOW", title: "Backup test series", synopsis: "A".repeat(35_000),
      releaseDate: date, poster: "", backdrop: "", totalSeasons: 1, totalEpisodes: 2,
      library: { create: [
        { userId: source.id, status: "IN_PROGRESS", favorite: true, addedAt: date },
        { userId: target.id, status: "WATCHED", favorite: false },
      ] },
      episodes: { create: [1, 2].map((number) => ({
        season: 1, number, title: `Episode ${number}`, airDate: date, runtime: 30,
        progress: { create: [
          { userId: source.id, watched: true, watchedAt: date },
          ...(number === 1 ? [{ userId: target.id, watched: false, watchedAt: date }] : []),
        ] },
      })) },
    },
    include: { episodes: { orderBy: { number: "asc" } } },
  })
  const movie = await prisma.media.create({
    data: {
      sourceId: movieSource, type: "MOVIE", title: `Backup film ${suffix}`, synopsis: "Film synopsis.",
      releaseDate: date, poster: "https://image.tmdb.org/t/p/w500/example.jpg", backdrop: "",
      library: { create: { userId: source.id, status: "WATCHED", favorite: true, addedAt: date } },
    },
  })

  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening))
  })
  try {
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    const origin = `http://127.0.0.1:${address.port}`
    const [sourceCookie, targetCookie] = await Promise.all(["source", "target"].map(async (role) => {
      const response = await fetch(`${origin}/api/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email(role), password }),
      })
      assert.equal(response.status, 200)
      const cookie = response.headers.get("set-cookie")?.split(";", 1)[0]
      assert.ok(cookie)
      return cookie
    }))
    const backupUrl = `${origin}/api/library/backup`
    const post = (body: string, cookie = targetCookie) => fetch(backupUrl, {
      method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body,
    })
    assert.equal((await fetch(backupUrl)).status, 401)
    assert.equal((await post("{}", "")).status, 401)

    const download = await fetch(backupUrl, { headers: { Cookie: sourceCookie } })
    assert.equal(download.status, 200)
    assert.equal(download.headers.get("cache-control"), "no-store")
    const body = await download.text()
    assert.ok(Buffer.byteLength(body) > 32 * 1024)
    assert.ok(!body.includes(source.id) && !body.includes(target.id) && !body.includes(passwordHash))
    const backup = JSON.parse(body)
    assert.equal(backup.format, "telly-tracker-library")
    assert.equal(backup.version, 1)
    assert.equal(backup.entries.length, 2)
    const showBackup = backup.entries.find((entry: { media: { sourceId: string } }) => entry.media.sourceId === showSource)
    assert.deepEqual(showBackup.media.episodes.map((episode: { progress: unknown }) => episode.progress), [
      { watched: true, watchedAt: date.toISOString() },
      { watched: true, watchedAt: date.toISOString() },
    ])

    assert.equal((await post("{broken")).status, 400)
    assert.equal((await post(JSON.stringify({ ...backup, version: 2 }))).status, 400)
    assert.equal((await post(JSON.stringify({ ...backup, entries: [...backup.entries, showBackup] }))).status, 400)
    assert.equal((await post(JSON.stringify({ ...backup, entries: Array(10_001).fill(null) }))).status, 413)
    assert.equal(await prisma.libraryEntry.count({ where: { userId: target.id } }), 1)

    // The complete shared catalog is reused, and current episode state wins.
    const completeRestore = await post(JSON.stringify({ ...backup, entries: [showBackup] }))
    assert.equal(completeRestore.status, 200)
    assert.deepEqual(await completeRestore.json(), { titlesAdded: 0, episodeRecordsAdded: 1 })
    assert.equal(await prisma.media.count({ where: { backupOwnerId: target.id } }), 0)
    assert.equal((await prisma.episodeProgress.findUniqueOrThrow({
      where: { userId_episodeId: { userId: target.id, episodeId: show.episodes[0].id } },
    })).watched, false)

    // Simulate an installation whose shared catalog is missing the movie and part of the show.
    await prisma.media.delete({ where: { id: movie.id } })
    await prisma.episode.delete({ where: { id: show.episodes[1].id } })
    const newerEpisode = await prisma.episode.create({
      data: { mediaId: show.id, season: 1, number: 3, title: "Newer episode", airDate: date, runtime: 40,
        progress: { create: { userId: target.id, watched: true, watchedAt: date } } },
    })
    const restore = await post(body)
    assert.equal(restore.status, 200)
    assert.deepEqual(await restore.json(), { titlesAdded: 1, episodeRecordsAdded: 1 })
    const restored = await prisma.libraryEntry.findMany({
      where: { userId: target.id }, orderBy: { media: { type: "asc" } },
      include: { media: { include: {
        episodes: { orderBy: { number: "asc" }, include: { progress: true } },
      } } },
    })
    assert.equal(restored.length, 2)
    const [restoredMovie, restoredShow] = restored
    assert.equal(restoredMovie.status, "WATCHED")
    assert.equal(restoredMovie.favorite, true)
    assert.equal(restoredMovie.addedAt.toISOString(), date.toISOString())
    assert.equal(restoredMovie.media.poster, movie.poster)
    assert.equal(restoredShow.status, "WATCHED")
    assert.equal(restoredShow.favorite, false)
    assert.notEqual(restoredShow.mediaId, show.id)
    assert.deepEqual(restoredShow.media.episodes.map(({ title, progress }) => [title, progress[0].watched]), [
      ["Episode 1", false], ["Episode 2", true], [newerEpisode.title, true],
    ])
    assert.deepEqual(await (await post(body)).json(), { titlesAdded: 0, episodeRecordsAdded: 0 })

    const otherHeaders = { Cookie: sourceCookie }
    const mediaUrl = `${origin}/api/media?q=${encodeURIComponent(movie.title)}`
    assert.deepEqual(await (await fetch(mediaUrl, { headers: otherHeaders })).json(), { media: [] })
    const otherDashboard = await (await fetch(`${origin}/api/dashboard`, { headers: otherHeaders })).json()
    assert.ok(otherDashboard.discover.every(({ id }: { id: string }) => id !== restoredMovie.mediaId))
    const attach = await fetch(`${origin}/api/library/${restoredMovie.mediaId}`, {
      method: "PATCH", headers: { ...otherHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ favorite: true }),
    })
    assert.equal(attach.status, 404)

    const roundTrip = await fetch(backupUrl, { headers: { Cookie: targetCookie } })
    assert.equal(roundTrip.status, 200)
    assert.deepEqual(await (await post(await roundTrip.text())).json(), { titlesAdded: 0, episodeRecordsAdded: 0 })
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
})
