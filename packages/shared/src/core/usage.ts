// Regla 41: uso de la app, por usuario.
import type { UserPublic } from './api.ts';
import type { Day } from './days.ts';

export const USAGE_PERIODS = [7, 30, 90] as const;
/** Lo de cada persona; los totales sin usuario no caducan. /privacidade promete un año. */
export const USAGE_RETENTION_DAYS = 365;

/**
 * POST /usage → 204: lo que solo sabe el navegador: nombre y hace cuántos ms pasó. Los nombres que no se conocen se ignoran.
 * `view:<ruta>`, `open:<ruta>#<diálogo>`, `push:<resultado>`, `mode:apk|installed|browser`, `theme:light|dark`,
 * `offline`, `network`, `js:<ruta>`, `slow:<ruta>`.
 */
export type UsageRequest = { events: [name: string, ago: number][] };

/** Los textos llegan ya en el idioma de quien los pide. */
export type UsageAction = {
  id: string;
  label: string;
  /** Personas que la acabaron; null en las que se hacen sin sesión. */
  people: number | null;
  /** null: no se sabe cuándo se empieza. */
  opened: number | null;
  done: number;
  undone: number;
  errors: { code: string; n: number }[];
};
export type UsageScreen = { path: string; label: string; people: number; n: number };
export type UsageIssue = { label: string; screen: string | null; people: number; n: number };

type UsageCommon = {
  days: number;
  actions: UsageAction[];
  screens: UsageScreen[];
  issues: UsageIssue[];
};
/** GET /admin/usage?days=7|30|90 */
export type UsageReport = UsageCommon & {
  daily: { day: Day; n: number }[];
  active: { today: number; week: number; month: number };
  funnels: { label: string; steps: { label: string; n: number }[] }[];
  /** Por semana de alta (lunes): cuántos entraron cada semana desde entonces; la 0 es la del alta. */
  cohorts: { week: Day; size: number; weeks: number[] }[];
  devices: { apk: number; installed: number; browser: number };
  themes: { light: number; dark: number };
  langs: { gl: number; es: number; en: number };
  /** De los totales sin usuario, desde el principio. `people`: media de personas al día. */
  months: { month: string; people: number; done: number; errors: number }[];
  /** Lo creado que nadie usa. */
  idle: { label: string; n: number; total: number }[];
  people: { user: UserPublic; off: boolean; activeDays: number; done: number; errors: number; lastDay: Day | null }[];
};

/** GET /admin/users/:id/usage?days= */
export type UserUsageReport = UsageCommon & {
  /** Lo desactivó en su perfil. */
  off: boolean;
  activeDays: number;
};
export type UsageEvent = { at: string; label: string; error: boolean };
/** GET /admin/users/:id/usage/events?skip= → de más reciente a más antiguo. */
export type UsageEventsResponse = { events: UsageEvent[]; hasMore: boolean };
