import { signToken, verifyToken } from './signed-token'

/**
 * Links to a printer's camera, relayed by the worker.
 *
 * The web tier decides who may watch and signs a link naming the printer; the
 * worker, which has no sessions, verifies it. The link is short-lived and the
 * worker ends a stream when its link expires, so the page has to come back
 * for a new one: someone who has since been demoted or banned is refused then,
 * instead of watching for as long as they keep the tab open.
 */

/** How long a camera link, and any stream opened with it, lasts. */
export const CAMERA_TICKET_TTL_MS = 5 * 60 * 1000

export interface CameraLinks {
  stream: string
  snapshot: string
  /** Epoch ms; the stream ends then. */
  expires: number
}

export function signCameraLinks(secret: string, hostId: string): CameraLinks {
  const { token, expires } = signToken(secret, 'camera', hostId, CAMERA_TICKET_TTL_MS)
  const query = `expires=${expires}&token=${token}`
  // Relative: nginx sends /api/camera/ to the worker, and the dev server's
  // rewrite does the same, so the browser never needs to know where it is.
  const base = `/api/camera/${encodeURIComponent(hostId)}`
  return { stream: `${base}/stream?${query}`, snapshot: `${base}/snapshot?${query}`, expires }
}

export function verifyCameraTicket(
  secret: string,
  hostId: string,
  token: string | null | undefined,
  expires: number,
): boolean {
  return verifyToken(secret, 'camera', hostId, token, expires)
}
