require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');

async function exportDatabase(client) {
  const tablesResult = await client.execute({
    sql: `SELECT name FROM sqlite_master
          WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
          ORDER BY name`
  });
  const tables = {};

  for (const { name } of tablesResult.rows) {
    const result = await client.execute({ sql: `SELECT * FROM "${name.replace(/"/g, '""')}"` });
    tables[name] = result.rows;
  }

  return tables;
}

async function createBackup() {
  if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_DELETED_DB_URL) {
    throw new Error('TURSO_DATABASE_URL and TURSO_DELETED_DB_URL must be configured.');
  }

  const primaryDb = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN
  });
  const archiveDb = createClient({
    url: process.env.TURSO_DELETED_DB_URL,
    authToken: process.env.TURSO_DELETED_DB_TOKEN
  });

  try {
    const snapshot = {
      createdAt: new Date().toISOString(),
      databases: {
        primary: await exportDatabase(primaryDb),
        deletedUsers: await exportDatabase(archiveDb)
      }
    };
    const backupDir = path.join(__dirname, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(backupDir, `turso-backup-${timestamp}.json`);
    fs.writeFileSync(backupPath, JSON.stringify(snapshot, (_, value) => (
      typeof value === 'bigint' ? value.toString() : value
    ), 2));
    console.log(`Turso data export created at: ${backupPath}`);
  } finally {
    await Promise.all([primaryDb.close(), archiveDb.close()]);
  }
}

createBackup().catch(err => {
  console.error('Turso data export failed:', err);
  process.exitCode = 1;
});
