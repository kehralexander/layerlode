/**
 * Regenerates the README screenshots from a freshly seeded instance.
 *
 *   npm run build -w @pb/web
 *   DATABASE_URL=postgres://…/empty_db npm run screenshots
 *
 * Needs an empty, migrated, disposable database, Playwright's Chromium and
 * ports 3000, 3001 and 7101-7104 free. It starts the built web app, the
 * worker and stand-in printers itself, seeds the instance (see seed.mts) and
 * writes into screenshots/. Pass page names to capture only some of them.
 *
 * The app uses the system sans-serif font. The committed screenshots were taken
 * with Noto Sans as fontconfig's sans-serif and system-ui, which is what most
 * Linux desktops show; Playwright's image has no Noto Sans of its own.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { createDb } from '@pb/db'
import { cameraFrame, writeDemoLibrary } from './library.mts'
import { startMockPrinters } from './mock-printers.mts'
import { ADMIN, seed } from './seed.mts'

if (!process.env.DATABASE_URL?.trim())
  throw new Error('Set DATABASE_URL to an empty, migrated database.')

const OUT = path.resolve('screenshots')
const BASE = 'http://localhost:3000'
const only = new Set(process.argv.slice(2))

const root = process.env.SCREENSHOT_ROOT ?? (await mkdtemp(path.join(tmpdir(), 'll-screenshots-')))
const env = {
  ...process.env,
  DATA_DIR: path.join(root, 'data'),
  LIBRARY_ROOTS: root,
  MANAGED_LIBRARY_ROOT: path.join(root, 'uploads'),
  BETTER_AUTH_SECRET: 'screenshots-only-secret-at-least-32-characters',
  BETTER_AUTH_URL: BASE,
  APP_URL: BASE,
  WORKER_URL: 'http://localhost:3001',
  WORKER_PORT: '3001',
  FILE_DELIVERY: 'node',
  NEXT_TELEMETRY_DISABLED: '1',
}
process.env.BETTER_AUTH_SECRET = env.BETTER_AUTH_SECRET
process.env.DATA_DIR = env.DATA_DIR

const children: ChildProcess[] = []
function start(name: string, command: string, args: string[]) {
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const log = (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n'))
      if (line.trim()) console.log(`[${name}] ${line}`)
  }
  child.stdout!.on('data', log)
  child.stderr!.on('data', log)
  children.push(child)
}

async function healthy(url: string) {
  const until = Date.now() + 90_000
  while (Date.now() < until) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      return
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`${url} did not come up`)
}

const libraryPath = path.join(root, 'library')
await mkdir(env.DATA_DIR, { recursive: true })
if (process.env.SCREENSHOT_REUSE !== '1') await writeDemoLibrary(libraryPath)
const stopPrinters = await startMockPrinters(await cameraFrame())
const { db, pool } = createDb()

try {
  start('web', process.execPath, [
    'node_modules/next/dist/bin/next',
    'start',
    'apps/web',
    '--port',
    '3000',
    '--hostname',
    '127.0.0.1',
  ])
  start('worker', process.execPath, ['node_modules/tsx/dist/cli.mjs', 'apps/worker/src/index.ts'])
  await healthy(`${BASE}/api/health`)
  await healthy('http://localhost:3001/health')

  // SCREENSHOT_REUSE=1 re-captures from an instance an earlier run seeded.
  const dragon =
    process.env.SCREENSHOT_REUSE === '1'
      ? (
          await db.execute<{ public_id: string }>(
            sql`SELECT public_id FROM models WHERE name = 'Articulated Dragon'`,
          )
        ).rows[0]!.public_id
      : (await seed(db, libraryPath)).dragon
  // Let the printer watch read every printer once.
  await new Promise((resolve) => setTimeout(resolve, 8_000))

  const browser = await chromium.launch()
  // Sign in once: better-auth rate-limits sign-ins, and every shot is its own context.
  const login = await browser.newPage()
  await login.goto(`${BASE}/login`)
  await login.locator('input[name="email"]').fill(ADMIN.email)
  await login.locator('input[name="password"]').fill(ADMIN.password)
  await login.getByRole('button', { name: 'Sign in', exact: true }).click()
  await login.waitForURL(`${BASE}/`)
  const storageState = await login.context().storageState()
  await login.close()
  const shoot = async (
    name: string,
    url: string,
    options: {
      width?: number
      height?: number
      dark?: boolean
      prepare?: (page: Page) => Promise<void>
    } = {},
  ) => {
    if (only.size && !only.has(name)) return
    const context = await browser.newContext({
      viewport: { width: options.width ?? 1280, height: options.height ?? 800 },
      colorScheme: options.dark ? 'dark' : 'light',
      timezoneId: 'Europe/Berlin',
      locale: 'en-GB',
      storageState,
    })
    await context.addInitScript(
      (theme) => localStorage.setItem('theme', theme),
      options.dark ? 'dark' : 'light',
    )
    const page = await context.newPage()
    await page.goto(`${BASE}${url}`)
    await page.waitForLoadState('networkidle')
    try {
      await options.prepare?.(page)
    } catch (error) {
      if (process.env.SCREENSHOT_REUSE !== '1') throw error
      console.log(`[${name}] prepare failed: ${(error as Error).message.split('\n')[0]}`)
    }
    // Thumbnails fade in; give images and fonts a moment to settle.
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(1_200)
    const file = path.join(OUT, `${name}.png`)
    await mkdir(path.dirname(file), { recursive: true })
    await page.screenshot({ path: file })
    console.log(`wrote ${path.relative(process.cwd(), file)}`)
    await context.close()
  }

  await shoot('models', '/models')
  await shoot('model-viewer', `/models/${dragon}`, {
    prepare: async (page) => {
      await page.getByRole('button', { name: '3D', exact: true }).first().click()
      await page.locator('canvas').first().waitFor()
      await page.waitForTimeout(2_000)
    },
  })
  await shoot('search', '/models', {
    prepare: async (page) => {
      await page.getByRole('link', { name: /^organizer\b/ }).click()
      await page.waitForURL(/tag=/)
      await page.waitForLoadState('networkidle')
    },
  })
  await shoot('print-queue', '/queue')
  await shoot('print-history', '/prints')
  await shoot('dashboard', '/')
  await shoot('printers', '/printers', {
    prepare: async (page) => {
      await page
        .getByRole('button', { name: /show camera/i })
        .first()
        .click()
      await page.waitForTimeout(2_000)
    },
  })
  await shoot('filaments/library', '/filaments', { width: 1440, height: 1000 })
  await shoot('diagnostics-health', '/admin/health', {
    height: 860,
    dark: true,
    // The nightly check ran before thumbnails existed; ask again so "no preview" is gone.
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Check again' }).click()
      await page.waitForTimeout(5_000)
      await page.reload()
      await page.waitForLoadState('networkidle')
    },
  })
  await browser.close()
} finally {
  for (const child of children) child.kill('SIGTERM')
  await stopPrinters()
  await pool.end()
}
