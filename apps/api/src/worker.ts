import { createApp } from './app.ts';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  CARTINOS_SECRET: string;
}

export default createApp() satisfies ExportedHandler<Env>;
