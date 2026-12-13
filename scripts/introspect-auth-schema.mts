/**
 * Prints the exact table shape better-auth expects for the installed version,
 * then checks packages/db/src/schema/auth.ts against it. The @better-auth/cli
 * lags the library, so this is the authoritative source when reconciling the
 * Drizzle schema after an upgrade. Exits 1 when the schema has drifted.
 *
 *   npm run auth:schema
 *
 * Builds the real auth instance, so it needs a reachable DATABASE_URL.
 */
process.env.BETTER_AUTH_SECRET ??= 'introspection-secret-at-least-32-chars'
process.env.DATABASE_URL ??= 'postgres://printbench:printbench@localhost:5433/printbench'

// Resolve better-auth from @pb/auth rather than the repo root: npm may not hoist
// it, and this must read the copy the app actually runs.
const { createRequire } = await import('node:module')
const { pathToFileURL } = await import('node:url')
const authRequire = createRequire(new URL('../packages/auth/package.json', import.meta.url))
const { getAuthTables } = (await import(
  pathToFileURL(authRequire.resolve('better-auth/db')).href
)) as typeof import('better-auth/db')
const { getTableColumns, getTableName, isTable } = await import('drizzle-orm')
// The instance lives behind getAuth() so importing @pb/auth does not open a
// database pool; the old `auth` export no longer exists.
const { getAuth } = await import('@pb/auth/auth')
const schema: Record<string, unknown> = await import('@pb/db/schema')

const drizzleTables = new Map(
  Object.values(schema)
    .filter(isTable)
    .map((table) => [getTableName(table), table]),
)

const drift: string[] = []
const tables = getAuthTables(getAuth().options)
for (const [key, table] of Object.entries(tables)) {
  console.log(`\n== ${key}  (table: ${table.modelName}) ==`)
  const drizzleTable = drizzleTables.get(table.modelName)
  if (!drizzleTable) drift.push(`table ${table.modelName} is missing from the Drizzle schema`)
  const columns = drizzleTable ? getTableColumns(drizzleTable) : {}

  for (const [field, def] of Object.entries(table.fields)) {
    const column = def.fieldName ?? field
    const bits: string[] = [def.type as string, def.required ? 'required' : 'optional']
    if (def.defaultValue !== undefined) bits.push('has-default')
    if (def.references) bits.push(`-> ${def.references.model}.${def.references.field}`)
    if (def.unique) bits.push('unique')
    console.log(`  ${column.padEnd(26)} ${bits.join(' ')}`)

    if (!drizzleTable) continue
    const drizzleColumn = columns[column]
    if (!drizzleColumn) {
      drift.push(`${table.modelName}.${column} is missing from the Drizzle schema`)
    } else if (def.required && !drizzleColumn.notNull) {
      drift.push(`${table.modelName}.${column} is required by better-auth but nullable here`)
    }
  }
}

if (drift.length > 0) {
  console.error('\nSchema drift against packages/db/src/schema/auth.ts:')
  for (const line of drift) console.error(`  - ${line}`)
  console.error('Update the schema, then run `npm run db:generate`.')
  process.exit(1)
}
console.log('\nNo drift: packages/db/src/schema/auth.ts has every column better-auth expects.')
process.exit(0)
