/**
 * Fired on `window` by anything that has just queued background work, so the
 * activity panel looks now instead of at its next idle poll, up to ten seconds
 * away. A hint only: the panel finds the work on its own either way.
 */
export const ACTIVITY_REFRESH_EVENT = 'layerlode:activity-refresh'
