/**
 * What an ACE dryer accepts, as KX-Bridge's own page holds it: 30-80 °C, for
 * 10 minutes to 24 hours. Its own module, with no imports, so the browser's
 * form can check the same limits the server does (`@pb/core/dryer`).
 */
export const DRY_LIMITS = { minC: 30, maxC: 80, minMin: 10, maxMin: 24 * 60 } as const
