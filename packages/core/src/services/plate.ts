import { sql } from 'drizzle-orm'
import type { Database } from '@pb/db'

/**
 * Whether a printer's build plate is clear, so a print is not started on top
 * of the last one.
 *
 * PrintBench cannot see the plate, so it never decides on its own that it is
 * clear. The printer watch marks it used whenever it sees a job start or end,
 * including jobs started at the machine. Only a person marks it clear: from
 * the printer card, or by confirming before a start. Until then, starting a
 * print asks first (see `plateNeedsConfirm`), and the check sits where every
 * start passes, in the send itself, not only in the UI.
 */

export type PlateState = 'clear' | 'used' | 'unknown'

/** When a start asks first; see the plate_check enum. */
export type PlateCheck = 'used' | 'always' | 'never'

export const PLATE_CHECKS: readonly PlateCheck[] = ['used', 'always', 'never']

export function isPlateCheck(value: unknown): value is PlateCheck {
  return typeof value === 'string' && (PLATE_CHECKS as readonly string[]).includes(value)
}

/** Whether starting a print here needs someone to say the plate is clear first. */
export function plateNeedsConfirm(host: {
  plateState: PlateState
  plateCheck: PlateCheck
}): boolean {
  if (host.plateCheck === 'never') return false
  if (host.plateCheck === 'always') return true
  // Unknown counts as used: a printer nobody has said anything about may have a print on it.
  return host.plateState !== 'clear'
}

/**
 * The printer watch saw a job start or end at `at`, so something is on the plate.
 *
 * A person who said the plate was clear after `at` wins. A job that ends after
 * a quiet spell is stamped when it went quiet, and the plate may have been
 * cleared in between; the watch would otherwise undo that minutes later.
 */
export async function markPlateUsed(db: Database, hostId: string, at: Date): Promise<void> {
  await db.execute(sql`
    UPDATE print_hosts
    SET plate_state = 'used', plate_changed_at = ${at}, plate_cleared_by = NULL
    WHERE id = ${hostId} AND (plate_changed_at IS NULL OR plate_changed_at <= ${at})`)
}

/** A person says the plate is clear. False when there is no such printer. */
export async function markPlateCleared(
  db: Database,
  hostId: string,
  userId: string,
  at: Date = new Date(),
): Promise<boolean> {
  const result = await db.execute(sql`
    UPDATE print_hosts
    SET plate_state = 'clear', plate_changed_at = ${at}, plate_cleared_by = ${userId}
    WHERE id = ${hostId}`)
  return (result.rowCount ?? 0) > 0
}

/** What a start may do about the plate: go ahead, or ask first and why. */
export type PlateAnswer =
  | { go: true; cleared: boolean }
  | { go: false; state: PlateState; since: Date | null; always: boolean }

/**
 * Settles the plate before a print starts: what every start path calls, and
 * what it obeys. `clear` is the person starting it saying the plate is clear,
 * in answer to being asked; it is recorded as theirs and the start goes ahead.
 */
export async function plateBeforeStart(
  db: Database,
  hostId: string,
  said: { userId: string; clear: boolean },
  now: Date = new Date(),
): Promise<PlateAnswer> {
  if (said.clear && (await markPlateCleared(db, hostId, said.userId, now))) {
    return { go: true, cleared: true }
  }
  const row = (
    await db.execute<{
      plate_state: PlateState
      plate_check: PlateCheck
      plate_changed_at: Date | null
    }>(sql`
      SELECT plate_state, plate_check, plate_changed_at FROM print_hosts WHERE id = ${hostId}`)
  ).rows[0]
  const host = {
    plateState: row?.plate_state ?? 'unknown',
    plateCheck: row?.plate_check ?? 'used',
  }
  if (!plateNeedsConfirm(host)) return { go: true, cleared: false }
  return {
    go: false,
    state: host.plateState,
    since: row?.plate_changed_at ? new Date(row.plate_changed_at) : null,
    always: host.plateCheck === 'always',
  }
}
