import { createHash } from "node:crypto"
import type { Prisma, PrismaClient } from "@prisma/client"
import express, { type ErrorRequestHandler } from "express"
import { z } from "zod"

const maxBackupBytes = 16 * 1024 * 1024
const maxTitles = 10_000
const maxEpisodes = 100_000
const date = z.iso.datetime()
const number = z.int().min(0).max(2_147_483_647)
const providerId = number.positive().nullable()
const string = (max: number) => z.string().max(max).refine((value) => !value.includes("\0"))

const identitySchema = z.strictObject({
  sourceId: string(512),
  tmdbId: providerId,
  tvmazeId: providerId,
  imdbId: string(128).nullable(),
  thetvdbId: providerId,
})

const episodeSchema = z.strictObject({
  season: number,
  number,
  title: string(2_048),
  airDate: date,
  runtime: number,
  image: string(2_048),
  progress: z.strictObject({ watched: z.boolean(), watchedAt: date }).nullable(),
})

const entrySchema = z.strictObject({
  favorite: z.boolean(),
  status: z.enum(["PLANNED", "IN_PROGRESS", "WATCHED"]),
  addedAt: date,
  media: z.strictObject({
    ...identitySchema.shape,
    type: z.enum(["SHOW", "MOVIE"]),
    title: string(2_048),
    synopsis: string(65_536),
    releaseDate: date,
    endDate: date.nullable(),
    productionStatus: string(256).nullable(),
    totalSeasons: number.nullable(),
    totalEpisodes: number.nullable(),
    poster: string(2_048),
    backdrop: string(2_048),
    episodes: z.array(episodeSchema),
  }),
})

const backupFormat = "telly-tracker-library"
const backupVersion = 1
const backupSchema = z.strictObject({
  format: z.literal(backupFormat),
  version: z.literal(backupVersion),
  exportedAt: date,
  entries: z.array(entrySchema),
})

type Backup = z.infer<typeof backupSchema>
type BackupMedia = z.infer<typeof entrySchema>["media"]
type Identity = z.infer<typeof identitySchema>
type EpisodePosition = { season: number; number: number }
type RestoreMedia = Identity & {
  id: string
  type: BackupMedia["type"]
  backupOwnerId: string | null
  episodes: (EpisodePosition & { id: string; title: string; airDate: Date; runtime: number; image: string })[]
}

export function visibleMedia(userId: string): Prisma.MediaWhereInput {
  return { OR: [{ backupOwnerId: null }, { backupOwnerId: userId }] }
}

function mediaIdentity({ sourceId, tmdbId, tvmazeId, imdbId, thetvdbId }: Identity): Identity {
  return { sourceId, tmdbId, tvmazeId, imdbId, thetvdbId }
}

async function exportLibrary(prisma: PrismaClient, userId: string) {
  const entries = await prisma.libraryEntry.findMany({
    where: { userId },
    orderBy: [{ addedAt: "asc" }, { mediaId: "asc" }],
    include: {
      media: {
        include: {
          episodes: {
            orderBy: [{ season: "asc" }, { number: "asc" }],
            include: { progress: { where: { userId }, select: { watched: true, watchedAt: true } } },
          },
        },
      },
    },
  })
  const sharedSources = new Set(entries.filter(({ media }) => !media.backupOwnerId).map(({ media }) => media.sourceId))
  return {
    format: backupFormat,
    version: backupVersion,
    exportedAt: new Date(),
    entries: entries.map(({ favorite, status, addedAt, media }) => {
      const identity = media.backupIdentity ? identitySchema.parse(media.backupIdentity) : mediaIdentity(media)
      if (media.backupOwnerId && sharedSources.has(identity.sourceId)) identity.sourceId = media.sourceId
      return {
        favorite, status, addedAt,
        media: {
          ...identity,
          type: media.type,
          title: media.title,
          synopsis: media.synopsis,
          releaseDate: media.releaseDate,
          endDate: media.endDate,
          productionStatus: media.productionStatus,
          totalSeasons: media.totalSeasons,
          totalEpisodes: media.totalEpisodes,
          poster: media.poster,
          backdrop: media.backdrop,
          episodes: media.episodes.map(({ season, number, title, airDate, runtime, image, progress }) => ({
            season, number, title, airDate, runtime, image, progress: progress[0] ?? null,
          })),
        },
      }
    }),
  }
}

function episodeKey({ season, number }: EpisodePosition) {
  return `${season}:${number}`
}

function sourceKey({ type, sourceId }: Pick<BackupMedia, "type" | "sourceId">) {
  return `${type}:${sourceId}`
}

function exceedsRecordLimit(entries: unknown[]) {
  if (entries.length > maxTitles) return true
  let episodeCount = 0
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null || !("media" in entry)) continue
    const media = entry.media
    if (typeof media !== "object" || media === null || !("episodes" in media) || !Array.isArray(media.episodes)) continue
    episodeCount += media.episodes.length
    if (episodeCount > maxEpisodes) return true
  }
  return false
}

function privateSourceId(userId: string, media: BackupMedia) {
  return `backup:${createHash("sha256").update(`${userId}:${sourceKey(media)}`).digest("hex")}`
}

function providerKeys(media: Identity & { type: BackupMedia["type"] }) {
  return [
    media.tmdbId ? `${media.type}:tmdb:${media.tmdbId}` : null,
    media.tvmazeId ? `${media.type}:tvmaze:${media.tvmazeId}` : null,
    media.imdbId ? `${media.type}:imdb:${media.imdbId}` : null,
    media.thetvdbId ? `${media.type}:thetvdb:${media.thetvdbId}` : null,
  ].filter((key) => key !== null)
}

function safeArtwork(value: string) {
  return /^(?:\/demo-posters\/[a-z0-9-]+\.webp|https:\/\/(?:image\.tmdb\.org\/t\/p|static\.tvmaze\.com\/uploads\/images)(?:\/[\w-]+)*\/[\w-]+\.(?:webp|jpe?g|png))$/i.test(value)
    ? value
    : ""
}

const mediaSelect = {
  id: true, type: true, sourceId: true, tmdbId: true, tvmazeId: true,
  imdbId: true, thetvdbId: true, backupOwnerId: true,
  episodes: { select: { id: true, season: true, number: true, title: true, airDate: true, runtime: true, image: true } },
} satisfies Prisma.MediaSelect

async function findRestoreMedia(transaction: Prisma.TransactionClient, userId: string, media: BackupMedia[]) {
  const candidates: RestoreMedia[] = []
  for (let offset = 0; offset < media.length; offset += 1_000) {
    const batch = media.slice(offset, offset + 1_000)
    const providerIds = <K extends "tmdbId" | "tvmazeId" | "imdbId" | "thetvdbId">(key: K) =>
      [...new Set(batch.map((item) => item[key]).filter((id) => id !== null))]
    candidates.push(...await transaction.media.findMany({
      where: {
        OR: [
          { backupOwnerId: userId, sourceId: { in: batch.flatMap((item) => [item.sourceId, privateSourceId(userId, item)]) } },
          { backupOwnerId: null, OR: [
            { sourceId: { in: batch.map((item) => item.sourceId) } },
            { tmdbId: { in: providerIds("tmdbId") } },
            { tvmazeId: { in: providerIds("tvmazeId") } },
            { imdbId: { in: providerIds("imdbId") } },
            { thetvdbId: { in: providerIds("thetvdbId") } },
          ] },
        ],
      },
      select: mediaSelect,
    }))
  }
  return candidates
}

async function restoreLibrary(prisma: PrismaClient, userId: string, backup: Backup) {
  return prisma.$transaction(async (transaction) => {
    // Serialize restores for this account so overlapping uploads reuse the same snapshots.
    await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`
    const candidates = await findRestoreMedia(transaction, userId, backup.entries.map(({ media }) => media))
    const bySource = new Map(candidates.map((item) => [sourceKey(item), item]))
    const byProvider = new Map(candidates.flatMap((item) => providerKeys(item).map((key) => [key, item] as const)))
    const backupSources = new Set(backup.entries.map(({ media }) => sourceKey(media)))
    const claimedCatalogIds = new Set<string>()
    const libraryEntries: Prisma.LibraryEntryCreateManyInput[] = []
    const history: Prisma.EpisodeProgressCreateManyInput[] = []

    for (const { media, addedAt, status, favorite } of backup.entries) {
      const sourceId = privateSourceId(userId, media)
      const exact = bySource.get(sourceKey(media))
      const privateCopy = exact?.backupOwnerId ? exact : bySource.get(sourceKey({ type: media.type, sourceId }))
      const providerMatches = new Set(providerKeys(media).map((key) => byProvider.get(key)).filter(Boolean))
      let shared: RestoreMedia | undefined
      if (!media.sourceId.startsWith("backup:")) {
        shared = exact?.backupOwnerId === null ? exact : undefined
        if (!shared && providerMatches.size === 1) {
          const [match] = providerMatches
          if (match && !backupSources.has(sourceKey(match)) && !claimedCatalogIds.has(match.id)) shared = match
        }
      }
      if (shared) claimedCatalogIds.add(shared.id)
      const sharedEpisodeKeys = new Set(shared?.episodes.map(episodeKey))
      const catalogComplete = shared && media.episodes.every((episode) => sharedEpisodeKeys.has(episodeKey(episode)))
      const existing = privateCopy ?? (catalogComplete ? shared : undefined)
      const target = existing ?? await transaction.media.create({
        data: {
          sourceId, backupOwnerId: userId, backupIdentity: mediaIdentity(media),
          type: media.type, title: media.title, synopsis: media.synopsis,
          releaseDate: media.releaseDate, endDate: media.endDate, productionStatus: media.productionStatus,
          totalSeasons: media.totalSeasons, totalEpisodes: media.totalEpisodes,
          poster: safeArtwork(media.poster), backdrop: safeArtwork(media.backdrop),
        },
        select: mediaSelect,
      })

      const episodes = new Map(target.episodes.map((episode) => [episodeKey(episode), episode.id]))
      const snapshotEpisodes = new Map(media.episodes.map((episode) => [episodeKey(episode), episode]))
      if (target.backupOwnerId && shared) {
        // Keep newer catalog episodes and the user's existing tracking when a private copy is needed.
        for (const episode of shared.episodes) {
          const key = episodeKey(episode)
          if (!snapshotEpisodes.has(key)) snapshotEpisodes.set(key, { ...episode, airDate: episode.airDate.toISOString(), progress: null })
        }
      }
      const missingEpisodes = [...snapshotEpisodes.values()].filter((episode) => !episodes.has(episodeKey(episode)))
      if (missingEpisodes.length > 0) {
        const restored = await transaction.episode.createManyAndReturn({
          data: missingEpisodes.map(({ season, number, title, airDate, runtime, image }) => ({
            mediaId: target.id, season, number, title, airDate, runtime, image: safeArtwork(image),
          })),
          select: { id: true, season: true, number: true },
        })
        for (const episode of restored) episodes.set(episodeKey(episode), episode.id)
      }

      if (target.backupOwnerId && shared) {
        await moveTrackingToSnapshot(transaction, userId, shared, target.id, episodes)
      }
      libraryEntries.push({ userId, mediaId: target.id, addedAt, status, favorite })
      for (const episode of media.episodes) {
        const episodeId = episodes.get(episodeKey(episode))
        if (episodeId && episode.progress) history.push({ userId, episodeId, ...episode.progress })
      }
    }

    const titles = await transaction.libraryEntry.createMany({ data: libraryEntries, skipDuplicates: true })
    const progress = await transaction.episodeProgress.createMany({ data: history, skipDuplicates: true })
    return { titlesAdded: titles.count, episodeRecordsAdded: progress.count }
  }, { timeout: 60_000 })
}

async function moveTrackingToSnapshot(
  transaction: Prisma.TransactionClient,
  userId: string,
  shared: RestoreMedia,
  targetId: string,
  episodes: Map<string, string>,
) {
  const snapshotEntry = await transaction.libraryEntry.findUnique({
    where: { userId_mediaId: { userId, mediaId: targetId } },
    select: { id: true },
  })
  if (!snapshotEntry) {
    await transaction.libraryEntry.updateMany({
      where: { userId, mediaId: shared.id },
      data: { mediaId: targetId },
    })
  }
  const priorProgress = await transaction.episodeProgress.findMany({
    where: { userId, episode: { mediaId: shared.id } },
    select: { episode: { select: { season: true, number: true } }, watched: true, watchedAt: true },
  })
  const data = priorProgress.flatMap(({ episode, watched, watchedAt }) => {
    const episodeId = episodes.get(episodeKey(episode))
    return episodeId ? [{ userId, episodeId, watched, watchedAt }] : []
  })
  if (data.length) await transaction.episodeProgress.createMany({ data, skipDuplicates: true })
}

const handleUploadError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  const type = typeof error === "object" && error && "type" in error ? error.type : null
  if (type === "entity.too.large") {
    response.status(413).json({ error: "Choose a backup file of 16 MB or less." })
  } else if (type === "encoding.unsupported" || type === "charset.unsupported") {
    response.status(415).json({ error: "Choose an uncompressed Telly Tracker JSON backup." })
  } else if (type === "entity.parse.failed") {
    response.status(400).json({ error: "This file is not valid JSON." })
  } else {
    next(error)
  }
}

export function libraryBackupRouter(prisma: PrismaClient) {
  const router = express.Router()

  router.get("/", async (_request, response) => {
    const backup = await exportLibrary(prisma, response.locals.userId as string)
    const data = JSON.stringify(backup)
    response.set("Cache-Control", "no-store")
    if (exceedsRecordLimit(backup.entries) || Buffer.byteLength(data) > maxBackupBytes) {
      response.status(413).json({ error: "Your library is too large for a single backup." })
      return
    }
    response.type("json").send(data)
  })

  router.post("/", express.json({ limit: maxBackupBytes, inflate: false }), async (request, response) => {
    if (Array.isArray(request.body?.entries) && exceedsRecordLimit(request.body.entries)) {
      response.status(413).json({ error: "A backup can contain up to 10,000 titles and 100,000 episodes." })
      return
    }
    const backup = backupSchema.safeParse(request.body)
    if (!backup.success) {
      response.status(400).json({ error: "Choose a supported Telly Tracker library backup." })
      return
    }

    const entries = backup.data.entries.map(({ media }) => media)
    if (new Set(entries.map(sourceKey)).size !== entries.length ||
        entries.some(({ episodes }) => new Set(episodes.map(episodeKey)).size !== episodes.length)) {
      response.status(400).json({ error: "This backup contains duplicate titles or episodes." })
      return
    }
    response.json(await restoreLibrary(prisma, response.locals.userId as string, backup.data))
  })

  router.use(handleUploadError)
  return router
}
