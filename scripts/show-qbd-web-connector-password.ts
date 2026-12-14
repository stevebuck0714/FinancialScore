import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { decryptOAuthToken } from '../lib/encryption';

const username = process.argv[2];
const envFile = process.argv[3];

if (!username || !envFile) {
  throw new Error('Usage: npx tsx scripts/show-qbd-web-connector-password.ts <web-connector-username> <env-file>');
}

dotenv.config({ path: envFile, override: true });

const prisma = new PrismaClient();

async function main() {
  const dbHost = (() => {
    try {
      return new URL(process.env.DATABASE_URL || '').host;
    } catch {
      return 'unknown';
    }
  })();
  console.log(`Database host: ${dbHost}`);

  const connections = await prisma.accountingConnection.findMany({
    where: { platform: 'QUICKBOOKS' },
    select: { companyId: true, status: true, connectionMetadata: true },
  });

  const matches = connections.filter((connection) => {
    const metadata = (connection.connectionMetadata || {}) as Record<string, any>;
    const storedUsername = String(metadata.quickbooksDesktopCredentials?.webConnectorUsername || '').trim();
    return storedUsername === username;
  });

  if (matches.length === 0) {
    console.log(`No QuickBooks connection found with Web Connector username ${username}.`);
    return;
  }

  for (const connection of matches) {
    const credentials = ((connection.connectionMetadata || {}) as Record<string, any>).quickbooksDesktopCredentials || {};
    const encrypted = String(credentials.webConnectorPasswordEncrypted || '');
    console.log('');
    console.log(`Company ID:          ${connection.companyId}`);
    console.log(`Connection status:   ${connection.status}`);
    console.log(`Password updated at: ${credentials.webConnectorPasswordUpdatedAt || 'unknown'}`);
    if (!encrypted) {
      console.log('Saved password:      (none saved)');
      continue;
    }
    try {
      console.log(`Saved password:      ${decryptOAuthToken(encrypted)}`);
    } catch (error: any) {
      console.log(`Saved password:      FAILED TO DECRYPT (${error?.message || error})`);
    }
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
