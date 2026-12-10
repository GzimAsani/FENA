// `npm run setup`: everything a fresh clone needs before `npm run dev`. Safe to run again: it never
// overwrites server/.env, never resets the database, and seeds only an empty one.
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';

const step = (message) => console.log(`\n▶ ${message}`);
const run = (command) => execSync(command, { stdio: 'inherit' });

const required = readFileSync('.nvmrc', 'utf8').trim();
const major = process.versions.node.split('.')[0];
if (major !== required) {
  console.warn(`⚠ Node ${required} is expected (.nvmrc); this is Node ${process.versions.node}.`);
}

step('Configuration: server/.env');
if (existsSync('server/.env')) {
  console.log('  server/.env already exists: kept as it is.');
} else {
  copyFileSync('.env.example', 'server/.env');
  console.log('  Created server/.env from .env.example.');
}

step('PostgreSQL, Redis and Mailpit (Docker)');
run('docker compose up -d --wait');

step('Database: migrations and seed data');
run('npm run db:setup -w server');

console.log('\n✔ Ready. Start the API, worker and shop with:  npm run dev');
console.log(
  '  Shop http://localhost:5180 · Mailpit http://localhost:8025 · API docs http://localhost:3000/docs',
);
