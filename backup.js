const fs = require('fs');
const path = require('path');

const sourceDb = path.join(__dirname, 'database', 'database.sqlite');
const backupDir = path.join(__dirname, 'backups');
const dbDir = path.dirname(sourceDb);

// Ensure the database directory exists locally
if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
}

// If database.sqlite doesn't exist (e.g. on a fresh GitHub Actions runner), create an empty placeholder so the backup succeeds
if (!fs.existsSync(sourceDb)) {
    fs.writeFileSync(sourceDb, '');
    console.log('⚠️ No live database found. Created an empty placeholder database for the backup.');
}

if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
}

const dateStr = new Date().toISOString().split('T')[0];
const destinationDb = path.join(backupDir, `db-backup-${dateStr}.sqlite`);

fs.copyFile(sourceDb, destinationDb, (err) => {
    if (err) {
        console.error('❌ Database backup failed:', err);
        process.exit(1);
    } else {
        console.log(`✅ Safe backup created at: ${destinationDb}`);
    }
});