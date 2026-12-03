// Menjalankan satu berkas SQL di dalam satu transaksi: node scripts/apply-sql.js db/migrations/007_transaksi_rincian_layanan.sql
// Dipakai untuk database yang dibuat sebelum ada tabel schema_migrations (scripts/migrate.js akan mengulang migrasi lama).
// Gagal di tengah jalan = semua perubahan berkas itu dibatalkan.
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
require('dotenv').config();

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Pakai: node scripts/apply-sql.js <berkas.sql>');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL belum diatur.');
  const sql = fs.readFileSync(path.resolve(file), 'utf8');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    console.log(`Selesai: ${file}`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
