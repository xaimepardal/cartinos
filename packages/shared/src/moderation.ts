// Regra 37: condicións de uso, denuncias e bloqueos.
import type { UserPublic } from './api.ts';

/** Data das condicións vixentes (/condicions). Ao cambiala, todos teñen que volver aceptalas. */
export const TERMS_VERSION = '2026-12-22';
/** POST /me/terms → 204. 409 terms_outdated se xa hai outra versión. */
export type AcceptTermsRequest = { version: string };

export const REPORT_TYPES = ['user', 'product', 'calendar', 'meetup', 'pot', 'expense'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export const REPORT_REASONS = {
  harassment: 'Acoso ou ameazas',
  hate: 'Odio ou discriminación',
  sexual: 'Contido sexual ou violento',
  minors: 'Risco para menores',
  privacy: 'Datos persoais doutra persoa',
  fraud: 'Engano ou suplantación',
  illegal: 'Outro contido ilegal',
  other: 'Outro motivo',
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;
export const isReportReason = (v: unknown): v is ReportReason => typeof v === 'string' && Object.hasOwn(REPORT_REASONS, v);

export const MAX_REPORT_DETAILS = 500;
export const MAX_REPORTS_PER_DAY = 20;

/**
 * POST /reports → 201. 404 se quen denuncia non o ve; 409 already_reported se aínda está sen revisar;
 * 400 own_content; 429 too_many_reports.
 */
export type ReportRequest = { type: ReportType; id: number; reason: ReportReason; details: string };

/** removed: retirouse o contido (non vale para 'user'). actioned: tomáronse outras medidas. */
export type ReportOutcome = 'dismissed' | 'removed' | 'actioned';
export type AdminReport = {
  id: number;
  type: ReportType;
  /** O texto denunciado, tal como estaba ao denuncialo. */
  label: string;
  reason: ReportReason;
  details: string;
  reporter: UserPublic;
  author: UserPublic;
  createdAt: string;
  resolvedAt: string | null;
  outcome: ReportOutcome | null;
  /** Onde velo, se o admin pode abrilo. */
  url: string | null;
};
/** GET /admin/reports → primeiro as abertas; as resoltas bórranse aos 180 días. */
export type AdminReportListResponse = { reports: AdminReport[] };
/** POST /admin/reports/:id/resolve → 204. 409 already_resolved. */
export type ResolveReportRequest = { outcome: ReportOutcome };

/** GET /blocks. POST /blocks {username} → 201 BlockedUser. DELETE /blocks/:userId → 204. */
export type BlockListResponse = { users: UserPublic[] };
export type BlockRequest = { username: string };
