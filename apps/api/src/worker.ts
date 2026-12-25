import { createApp } from './app.ts';
import type { AiRunner } from './core/ai.ts';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  COLEGAS_SECRET: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  BACKUPS?: KVNamespace;
  FILES?: R2Bucket;
  AI?: AiRunner;
  AI_URL?: string;
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  RESEND_API_URL?: string;
  GITHUB_TOKEN?: string;
  APP_ORIGIN?: string;
  ANDROID_PACKAGE?: string;
  ANDROID_CERT_SHA256?: string;
}

export default createApp() satisfies ExportedHandler<Env>;
