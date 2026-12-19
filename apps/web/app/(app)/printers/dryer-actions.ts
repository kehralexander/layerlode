'use server'

import { eq } from 'drizzle-orm'
import {
  can,
  decryptSecret,
  readAceDryers,
  startAceDrying,
  stopAceDrying,
  type AceDryers,
  type DryerResult,
} from '@pb/core'
import { getSessionUser } from '@pb/auth'
import { getDb, schema } from '@pb/db'
import { audit } from '@/lib/audit'

async function findHost(hostId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(hostId)) return null
  const [host] = await getDb()
    .select()
    .from(schema.printHosts)
    .where(eq(schema.printHosts.id, hostId))
    .limit(1)
  if (!host) return null
  return {
    id: host.id,
    name: host.name,
    protocol: host.protocol,
    endpoint: host.endpoint,
    apiKey: decryptSecret(host.credentials),
  }
}

/**
 * A printer's ACE dryers, or null when it has none or cannot say. Anyone who
 * may see the printer may see them: it is status, like the temperatures.
 */
export async function readDryers(hostId: string): Promise<AceDryers | null> {
  if (!can(await getSessionUser(), 'model:view')) return null
  const host = await findHost(hostId)
  return host ? readAceDryers(host) : null
}

/** Heating the ACE writes to the printer, so it needs what sending a print needs. */
export async function startDrying(
  hostId: string,
  aceId: number,
  tempC: number,
  durationMin: number,
): Promise<DryerResult> {
  const user = await getSessionUser()
  if (!user || !can(user, 'printhost:send')) return { ok: false, error: 'Not permitted.' }
  const host = await findHost(hostId)
  if (!host) return { ok: false, error: 'That printer is gone.' }

  const result = await startAceDrying(host, { aceId, tempC, durationMin })
  if (!result.ok) return result

  await audit(
    user,
    'printer.drying_started',
    { type: 'printer', id: host.id, label: host.name },
    { ace: aceId + 1, tempC, durationMin },
  )
  return result
}

export async function stopDrying(hostId: string, aceId: number): Promise<DryerResult> {
  const user = await getSessionUser()
  if (!user || !can(user, 'printhost:send')) return { ok: false, error: 'Not permitted.' }
  const host = await findHost(hostId)
  if (!host) return { ok: false, error: 'That printer is gone.' }

  const result = await stopAceDrying(host, aceId)
  if (!result.ok) return result

  await audit(
    user,
    'printer.drying_stopped',
    { type: 'printer', id: host.id, label: host.name },
    { ace: aceId + 1 },
  )
  return result
}
