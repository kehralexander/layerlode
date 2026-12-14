'use server'

import { eq } from 'drizzle-orm'
import {
  can,
  cameraEndpoints,
  decryptSecret,
  signCameraLinks,
  startPrinterCamera,
  type CameraLinks,
} from '@pb/core'
import { getSessionUser } from '@pb/auth'
import { getDb, schema } from '@pb/db'
import { audit } from '@/lib/audit'

export type CameraLinkResult = ({ ok: true } & CameraLinks) | { ok: false; error: string }

async function findHost(hostId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(hostId)) return null
  const [host] = await getDb()
    .select()
    .from(schema.printHosts)
    .where(eq(schema.printHosts.id, hostId))
    .limit(1)
  return host ?? null
}

/**
 * Links to a printer's camera, relayed by the worker.
 *
 * Called when someone opens the camera and again before the links expire, so
 * the permission is checked every few minutes for as long as they watch. Only
 * the links leave the server: the printer's address and key stay with the
 * worker, which reads them itself.
 */
export async function openCamera(hostId: string): Promise<CameraLinkResult> {
  const user = await getSessionUser()
  if (!can(user, 'printhost:camera')) return { ok: false, error: 'Not permitted.' }

  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret) return { ok: false, error: 'Cameras are not configured on this server.' }

  const host = await findHost(hostId)
  if (!host) return { ok: false, error: 'That printer is gone.' }
  if (!cameraEndpoints(host)) return { ok: false, error: `${host.name} has no camera to show.` }

  return { ok: true, ...signCameraLinks(secret, host.id) }
}

/**
 * Switches a printer's camera on. It writes to the printer, so it needs what
 * sending a print needs. There is no "off": see startPrinterCamera.
 */
export async function turnCameraOn(
  hostId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await getSessionUser()
  if (!user || !can(user, 'printhost:send') || !can(user, 'printhost:camera')) {
    return { ok: false, error: 'Not permitted.' }
  }

  const host = await findHost(hostId)
  if (!host) return { ok: false, error: 'That printer is gone.' }

  const result = await startPrinterCamera({
    id: host.id,
    name: host.name,
    protocol: host.protocol,
    endpoint: host.endpoint,
    apiKey: decryptSecret(host.credentials),
  })
  if (!result.ok) return result

  await audit(user, 'printer.camera_started', { type: 'printer', id: host.id, label: host.name })
  return { ok: true }
}
