import { createApp } from './app.ts';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  CARTINOS_SECRET: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  BACKUPS?: KVNamespace;
  FILES?: R2Bucket;
}

export default createApp() satisfies ExportedHandler<Env>;
