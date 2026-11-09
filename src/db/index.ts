import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as dotenv from 'dotenv';
import * as schema from './schema.ts';

dotenv.config();

declare global {
  var _postgresPool: Pool | undefined;
  var _schemaInitPromise: Promise<void> | undefined;
}

export const SUPABASE_PROJECT_REF = 'dlndhdbekdlvvtaivsax';
export const SUPABASE_URL =
  process.env.SUPABASE_URL?.trim() ||
  `https://${SUPABASE_PROJECT_REF}.supabase.co`;

export const getDatabaseUrl = (): string | undefined => {
  const explicitUrl =
    process.env.SUPABASE_DB_URL?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    process.env.POSTGRES_URL?.trim() ||
    process.env.NEON_DATABASE_URL?.trim();

  if (explicitUrl) {
    return explicitUrl;
  }

  // If user only sets SUPABASE_DB_PASSWORD on Vercel, build the Supabase Postgres URI automatically
  const supabasePassword = process.env.SUPABASE_DB_PASSWORD?.trim();
  if (supabasePassword) {
    const encodedPwd = encodeURIComponent(supabasePassword);
    const poolerHost =
      process.env.SUPABASE_POOLER_HOST?.trim() ||
      `db.${SUPABASE_PROJECT_REF}.supabase.co`;
    const dbUser =
      poolerHost.includes('pooler.supabase.com')
        ? `postgres.${SUPABASE_PROJECT_REF}`
        : 'postgres';
    return `postgresql://${dbUser}:${encodedPwd}@${poolerHost}:5432/postgres`;
  }

  return undefined;
};

export const createPool = () => {
  if (!global._postgresPool) {
    const connectionString = getDatabaseUrl();

    if (connectionString) {
      const needsSsl =
        connectionString.includes('supabase.co') ||
        connectionString.includes('supabase.com') ||
        connectionString.includes('neon.tech') ||
        connectionString.includes('sslmode=require') ||
        connectionString.includes('vercel-storage.com');

      global._postgresPool = new Pool({
        connectionString,
        ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 15000,
      });
    } else {
      global._postgresPool = new Pool({
        host: process.env.SQL_HOST,
        user: process.env.SQL_USER,
        password: process.env.SQL_PASSWORD,
        database: process.env.SQL_DB_NAME,
        port: Number(process.env.SQL_PORT) || 5432,
        max: 10,
        connectionTimeoutMillis: 15000,
      });
    }

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle PostgreSQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });

/**
 * Automatically creates the users, projects, and project_ratings tables
 * when connecting to a fresh Neon PostgreSQL database for the first time.
 */
export async function ensureDatabaseTables(): Promise<void> {
  if (!global._schemaInitPromise) {
    global._schemaInitPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          uid TEXT NOT NULL UNIQUE,
          email TEXT NOT NULL,
          display_name TEXT,
          created_at TIMESTAMP DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS projects (
          id SERIAL PRIMARY KEY,
          user_id INTEGER REFERENCES users(id),
          title TEXT NOT NULL,
          author TEXT NOT NULL,
          webapp_url TEXT NOT NULL,
          thumbnail_url TEXT,
          description TEXT NOT NULL,
          features JSONB NOT NULL,
          likes INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMP DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS project_ratings (
          id SERIAL PRIMARY KEY,
          project_id INTEGER NOT NULL REFERENCES projects(id),
          reviewer_name TEXT NOT NULL,
          stars INTEGER NOT NULL,
          comment TEXT,
          created_at TIMESTAMP DEFAULT NOW()
        );
      `);
    })().catch((err) => {
      global._schemaInitPromise = undefined;
      throw err;
    });
  }
  return global._schemaInitPromise;
}
