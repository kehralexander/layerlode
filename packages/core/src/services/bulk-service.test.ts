// @covers BULK-001
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import { createDb } from '@pb/db'
import {
  BulkError,
  likeModels,
  planBulkMove,
  removeModels,
  resolveBulkModels,
  setCollectionMembershipMany,
} from './bulk-service'
import { BrowseError, createCollection } from './browse-service'
import { toggleLike } from './list-service'

/**
 * Acting on a selection of models.
 *
 * What matters is that a selection gets exactly the answers each model would
 * get on its own, model by model: one refusal does not sink the rest, and no
 * refusal the single path makes is lost because the models came as a group.
 */

const SOURCE = 'b1c00000-0000-4000-8000-000000000001'
const OTHER_SOURCE = 'b1c00000-0000-4000-8000-000000000002'
const DESTINATION = 'b1c00000-0000-4000-8000-000000000003'
const READ_ONLY = 'b1c00000-0000-4000-8000-000000000004'
const LIBRARIES = [SOURCE, OTHER_SOURCE, DESTINATION, READ_ONLY]
const USER = 'bulk-test-user'
const COLLECTION_NAME = 'BulkFixture Collection'

describe('bulk actions over a selection', { tags: ['integration'] }, () => {
  let pool: ReturnType<typeof createDb>['pool']
  let db: ReturnType<typeof createDb>['db']
  let base = ''

  beforeAll(() => {
    ;({ pool, db } = createDb())
  })

  afterAll(async () => {
    await cleanup()
    if (base) await rm(base, { recursive: true, force: true })
    await pool.end()
  })

  beforeEach(async () => {
    await cleanup()
    if (base) await rm(base, { recursive: true, force: true })
    base = await mkdtemp(path.join(tmpdir(), 'pb-bulk-'))
    const root = (name: string) => path.join(base, name)
    for (const name of ['source', 'other', 'destination', 'mine']) {
      await mkdir(root(name), { recursive: true })
    }

    await db.execute(sql`
      INSERT INTO libraries (id, name, kind, backend, path, allow_writes, write_sidecar) VALUES
        (${SOURCE}, 'Source', 'managed', 'local', ${root('source')}, true, false),
        (${OTHER_SOURCE}, 'Other', 'managed', 'local', ${root('other')}, true, false),
        (${DESTINATION}, 'Destination', 'managed', 'local', ${root('destination')}, true, false),
        (${READ_ONLY}, 'My Own Files', 'in_place', 'local', ${root('mine')}, false, false)`)

    const model = (library: string, modelPath: string, publicId: string, isPackage = false) =>
      db.execute(sql`
        INSERT INTO models (library_id, path, name, slug, public_id, is_package)
        VALUES (${library}, ${modelPath}, ${modelPath}, ${publicId}, ${publicId}, ${isPackage})`)

    await model(SOURCE, 'Alpha', 'bulk-alpha')
    await model(SOURCE, 'Shared', 'bulk-shared-1')
    await model(OTHER_SOURCE, 'Shared', 'bulk-shared-2')
    await model(READ_ONLY, 'Theirs', 'bulk-theirs')
    await model(SOURCE, 'Pack', 'bulk-pack', true)
    await model(SOURCE, 'Taken', 'bulk-taken')
    await model(DESTINATION, 'Taken', 'bulk-already-there')

    await db.execute(sql`
      INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
      VALUES (${USER}, ${USER}, ${`${USER}@example.test`}, false, now(), now())`)
  })

  async function cleanup() {
    await db.execute(sql`DELETE FROM lists WHERE user_id = ${USER}`)
    await db.execute(sql`DELETE FROM "user" WHERE id = ${USER}`)
    await db.execute(sql`DELETE FROM collections WHERE name = ${COLLECTION_NAME}`)
    await db.execute(
      sql`DELETE FROM model_exclusions WHERE library_id IN (${sql.join(
        LIBRARIES.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    )
    await db.execute(
      sql`DELETE FROM libraries WHERE id IN (${sql.join(
        LIBRARIES.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    )
  }

  const resolve = async (...publicIds: string[]) => resolveBulkModels(db, publicIds)

  it('reports models that no longer exist instead of dropping them', async () => {
    const { found, missing } = await resolve('bulk-alpha', 'bulk-gone', 'bulk-alpha')
    expect(found.map((model) => model.publicId)).toEqual(['bulk-alpha'])
    expect(missing).toEqual([
      { publicId: 'bulk-gone', ok: false, error: 'That model no longer exists.' },
    ])
    await expect(resolveBulkModels(db, [])).rejects.toBeInstanceOf(BulkError)
  })

  /*
   * Every model is checked as the single move checks it, and a selection adds
   * one refusal of its own: two models that would land on the same path.
   */
  it('queues what can move and says why each of the rest cannot', async () => {
    const { found } = await resolve(
      'bulk-alpha',
      'bulk-shared-1',
      'bulk-shared-2',
      'bulk-theirs',
      'bulk-pack',
      'bulk-taken',
    )
    const plan = await planBulkMove(db, found, DESTINATION)

    expect(plan.destination).toEqual({ id: DESTINATION, name: 'Destination' })
    expect(plan.accepted.map((model) => model.publicId)).toEqual(['bulk-alpha', 'bulk-shared-1'])
    const reasons = Object.fromEntries(plan.refused.map((r) => [r.publicId, r.error]))
    expect(Object.keys(reasons).sort()).toEqual([
      'bulk-pack',
      'bulk-shared-2',
      'bulk-taken',
      'bulk-theirs',
    ])
    expect(reasons['bulk-shared-2']).toMatch(/also selected/)
    expect(reasons['bulk-theirs']).toMatch(/read-only/)
    expect(reasons['bulk-taken']).toMatch(/already at Taken/)
    expect(reasons['bulk-pack']).toMatch(/package/)

    // Planning moves nothing: the worker does that, one job per model.
    const rows = await db.execute<{ library_id: string }>(
      sql`SELECT library_id FROM models WHERE public_id = 'bulk-alpha'`,
    )
    expect(rows.rows[0]?.library_id).toBe(SOURCE)
  })

  it('removes each model with its exclusion, keeps packages, and touches no files', async () => {
    const { found } = await resolve('bulk-alpha', 'bulk-pack')
    const outcomes = await removeModels(db, found, USER)
    expect(outcomes.map(({ publicId, ok }) => ({ publicId, ok }))).toEqual([
      { publicId: 'bulk-alpha', ok: true },
      { publicId: 'bulk-pack', ok: false },
    ])

    const left = await db.execute<{ public_id: string }>(
      sql`SELECT public_id FROM models WHERE public_id IN ('bulk-alpha', 'bulk-pack')`,
    )
    expect(left.rows.map((row) => row.public_id)).toEqual(['bulk-pack'])
    // The exclusion is what stops the next scan from bringing it straight back.
    const excluded = await db.execute<{ path: string }>(
      sql`SELECT path FROM model_exclusions WHERE library_id = ${SOURCE}`,
    )
    expect(excluded.rows.map((row) => row.path)).toEqual(['Alpha'])
  })

  // Liking a mixed selection must not unlike what was already liked.
  it('likes every model, leaving ones already liked liked', async () => {
    const { found } = await resolve('bulk-alpha', 'bulk-taken')
    await toggleLike(db, USER, found[0]!.id)
    await likeModels(db, USER, found)
    const liked = await db.execute<{ public_id: string }>(sql`
      SELECT m.public_id FROM list_items li
      JOIN lists l ON l.id = li.list_id
      JOIN models m ON m.id = li.model_id
      WHERE l.user_id = ${USER} AND l.kind = 'liked'
      ORDER BY m.public_id`)
    expect(liked.rows.map((row) => row.public_id)).toEqual(['bulk-alpha', 'bulk-taken'])
  })

  it('adds a selection to a collection and takes it out again', async () => {
    const { slug } = await createCollection(db, { name: COLLECTION_NAME })
    const collection = await db.execute<{ id: string }>(
      sql`SELECT id FROM collections WHERE slug = ${slug}`,
    )
    const collectionId = collection.rows[0]!.id
    const { found } = await resolve('bulk-alpha', 'bulk-taken')

    const members = async () =>
      (
        await db.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM collection_models WHERE collection_id = ${collectionId}`,
        )
      ).rows[0]!.n

    const added = await setCollectionMembershipMany(db, collectionId, found, true)
    expect(added.collectionName).toBe(COLLECTION_NAME)
    expect(await members()).toBe(2)
    await setCollectionMembershipMany(db, collectionId, found.slice(0, 1), false)
    expect(await members()).toBe(1)

    await expect(
      setCollectionMembershipMany(db, 'b1c00000-0000-4000-8000-0000000000ff', found, true),
    ).rejects.toBeInstanceOf(BrowseError)
  })
})
