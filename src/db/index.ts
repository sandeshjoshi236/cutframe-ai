import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export function isDatabaseConfigured(): boolean {
  const databaseUrl = process.env['DATABASE_URL']?.trim();
  const sqlHost = process.env['SQL_HOST']?.trim();
  return Boolean(databaseUrl || sqlHost);
}

export function getDatabaseMissingMessage(): string | null {
  if (isDatabaseConfigured()) return null;
  return 'Database is not configured. Set DATABASE_URL (PostgreSQL connection string) or SQL_HOST, SQL_USER, SQL_PASSWORD, and SQL_DB_NAME in your environment variables.';
}

function buildPoolConfig(): PoolConfig {
  const databaseUrl = process.env['DATABASE_URL']?.trim();
  if (databaseUrl) {
    const isLocal =
      /localhost|127\.0\.0\.1|\[::1\]/i.test(databaseUrl) ||
      /[?&]sslmode=disable/i.test(databaseUrl);
    return {
      connectionString: databaseUrl,
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
      max: process.env['VERCEL'] ? 3 : 10,
      idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 15000,
    };
  }

  return {
    host: process.env['SQL_HOST'],
    user: process.env['SQL_USER'],
    password: process.env['SQL_PASSWORD'],
    database: process.env['SQL_DB_NAME'],
    port: process.env['SQL_PORT'] ? Number(process.env['SQL_PORT']) : undefined,
    max: process.env['VERCEL'] ? 3 : 10,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 15000,
  };
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool(buildPoolConfig());

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
