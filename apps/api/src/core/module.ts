// Contrato de un módulo con el núcleo. Un módulo solo importa de core/ y contracts/, y su SQL solo nombra sus tablas y las del núcleo
// (boundaries.test.ts).
import { CORE_TOPICS, type Text, type Topics } from '@colegas/shared';
import type { Ports } from '../contracts/index.ts';
import type { Ctx } from './context.ts';
import type { Db, Stmt } from './d1.ts';
import type { Router } from './http.ts';
import type { UserRow } from './model.ts';
import type { NotificationItem } from './notify.ts';

/** Lo que necesita un módulo fuera de una petición (cron, restauración). `Ctx` lo cumple. */
export type ModuleEnv = {
  db: Db;
  now: () => Date;
  modules: Registry;
  /** Lo activa notificationsInsert: hay push por enviar. */
  pushPending: boolean;
};

export type TableSpec = {
  name: string;
  cols: string[];
  blobs?: string[];
  /** Por defecto, la primera columna. */
  order?: string;
  where?: string;
  /** Migración que la creó: en copias anteriores queda vacía. */
  since?: string;
};

export type InvitationRow<D = unknown> = { id: number; userId: number; invitedBy: number; targetId: number; data: D };

/** `member`: ya está dentro; `full`: no cabe. */
export type Admission = 'ok' | 'member' | 'full';

/** `I`: lo que devuelve `info`. `D`: el JSON `data` de la invitación (p. ej. la parte ofrecida). */
export type InvitationTarget<I extends { name: string } = any, D = any> = {
  /** SELECT de un json_object con al menos `name`, por `i.target_id`. */
  info: string;
  url: (targetId: number) => string;
  /** Campos propios de la respuesta. */
  details?: (inv: InvitationRow<D>, info: I, now: Date) => object;
  /** INSERT … SELECT … FROM invitations WHERE id = inv.id: si ya no existe, no entra nadie. */
  join: (env: ModuleEnv, inv: InvitationRow<D>, info: I) => Stmt;
  /** ¿Puede `userId` cancelarla? (el admin de la app, siempre). */
  manages: (env: ModuleEnv, inv: InvitationRow<D>, info: I, userId: number) => boolean | Promise<boolean>;
  /** ¿Puede entrar `userId` con `data`? null: alguien sin cuenta (regla 45). */
  admits: (env: ModuleEnv, targetId: number, data: D, userId: number | null) => Promise<Admission>;
  /** `data` de un enlace nuevo, validado del cuerpo de la petición. */
  linkData?: (body: Record<string, unknown>) => D;
  /** Cuerpo del aviso a quien invitó; sin él no se le avisa. */
  answer?: (accepted: boolean) => Text;
  /** A quién más se avisa de que alguien aceptó. */
  watchers?: (info: I) => number[];
  /** Escritura adicional al aceptar, antes de borrar la invitación. */
  joined?: (env: ModuleEnv, inv: InvitationRow<D>, username: string) => Stmt;
};

export type ReportTarget = {
  /** SELECT `author` y `label` del contenido ?2, solo si lo ve ?1. */
  find: string;
  /** UPDATE que cambian el texto por ?1 y quitan los ficheros del contenido ?2, sin tocar importes. */
  remove: string | string[];
  /** Claves de R2 que se borran al retirarlo. */
  files?: (id: number) => string[];
  url: (id: number) => string;
  /** SQL del id que recibe `url`, por `r.target_id`, si no es el propio contenido. */
  urlId?: string;
};

export type ActivityEvent = { id: number; verb: string; ref: number | null; data: any };
export type ActivityInfo = { name: string; members: number[] };
/** Actividad de un tipo de grupo (regla 42). */
export type ActivitySource<I extends ActivityInfo = any> = {
  /** SELECT de un json_object con `name` y `members`, por `a.target_id` y `a.actor_id`. Sin fila no se avisa. */
  info: string;
  /** Los cambios seguidos de `actor` → avisos. `info.members` no lo incluye. */
  digest: (group: { targetId: number; actor: { id: number; username: string }; info: I; events: ActivityEvent[] }) => NotificationItem[];
};

export type AccountHooks = {
  /**
   * Termina lo que la cuenta tiene en marcha (regla 34), antes de `erase`. `actor`: quien elimina su cuenta; null al restaurar
   * una copia (sin avisos).
   */
  close?: (env: ModuleEnv, userIds: number[], actor: UserRow | null) => Promise<{ writes: Stmt[]; notices: NotificationItem[] }>;
  /** Borra lo personal y la saca de los grupos. `ids`: JSON. Idempotente. */
  erase: (env: ModuleEnv, ids: string) => Stmt[];
  /** Claves de R2 que quedarían huérfanas. */
  files?: (env: ModuleEnv, userId: number) => Promise<string[]>;
};

export type UserStats = {
  /** Escrituras previas a la lectura, en su mismo batch. `userId` null: todos. */
  sync: (env: ModuleEnv, userId: number | null) => Promise<Stmt[]>;
  /** Columnas SQL sobre `users u`. */
  columns: string;
  /** Lo que añaden a GET /me y a cada usuario de /admin/users. */
  me: (row: any) => object;
  admin: (row: any) => object;
};

export interface AppModule {
  id: string;
  /** Nombre visible. */
  name: Text;
  routes(router: Router<Ctx>): void;
  /** Tablas en orden de inserción (padres antes que hijas): van en las copias. */
  tables: TableSpec[];
  /** Tablas propias que no van en las copias y se vacían al restaurar. */
  ephemeral?: string[];
  /** Imágenes en D1: no van en las copias y se conservan al restaurar. */
  images?: { table: string; data: string; mime: string; at: string }[];
  provides?: Partial<Ports>;
  /** Por `invitations.kind`. */
  invitations?: Record<string, InvitationTarget>;
  /** Tipos de aviso que se pueden desactivar, con los `kind` de cada uno (regla 42). */
  topics?: Topics;
  /** Por `activity_events.scope`. */
  activity?: Record<string, ActivitySource>;
  /** Por `reports.type`. */
  reports?: Record<string, ReportTarget>;
  /** Condición SQL: los usuarios `a` y `b` se ven en este módulo (regla 37). */
  related?: (a: string, b: string) => string;
  account?: AccountHooks;
  /** Expresión SQL con los bytes de ficheros que tiene aquí el usuario `user` (regla 39). */
  storage?: (user: string) => string;
  userStats?: UserStats;
  usage?: UsageSpec;
  /** Lo que añade a la ficha del admin (GET /admin/users/:id). */
  adminUser?: (ctx: Ctx, userId: number) => Promise<object>;
  /** Cada 5 min, aislado de los demás. Devuelve contadores para el log. */
  cron?: (env: ModuleEnv) => Promise<Record<string, number>>;
}

/** Lo que se mide de una acción (regla 41). Rutas como 'POST /api/pots'. */
export type UsageActionSpec = {
  label: Text;
  /** Dónde empieza: ruta de la API, pantalla ('/product/new') o diálogo ('/botes#create-dialog'). */
  open?: string;
  done: readonly string[];
  undo?: readonly string[];
};
export type UsageSpec = {
  /** Por ruta de la web. */
  screens: Record<string, Text>;
  actions: Record<string, UsageActionSpec>;
  /** SELECT de `total` y `n` (los que nadie usa). ?1: hace 30 días; ?2: hace 7. */
  idle?: { label: Text; sql: string }[];
};

/** Historia del esquema (schema.ts), para restaurar copias antiguas. */
export type Schema = {
  SCHEMA_MIGRATION: string;
  isCompatible: (migration: unknown) => migration is string;
  dropOldTables: (migration: string, tables: Record<string, unknown>) => void;
  upgradeBackup: (migration: string, tables: Record<string, Record<string, unknown>[]>) => void;
};

/** Une mapas de los módulos; una clave repetida es un error de programación. */
function merge<T>(what: string, maps: Record<string, T>[]): Record<string, T> {
  const out: Record<string, T> = Object.create(null);
  for (const [key, value] of maps.flatMap((m) => Object.entries(m))) {
    if (key in out) throw new Error(`módulos: ${what} duplicado: ${key}`);
    out[key] = value;
  }
  return out;
}

/** Los módulos activos (modules.ts) y lo que aportan al núcleo. */
export class Registry {
  readonly list: readonly AppModule[];
  readonly schema: Schema;
  readonly ports: Partial<Ports>;
  readonly tables: readonly TableSpec[];
  readonly invitations: Record<string, InvitationTarget>;
  readonly reports: Record<string, ReportTarget>;
  readonly activity: Record<string, ActivitySource>;
  /** Tipos de aviso que se pueden desactivar. */
  readonly topics: readonly string[];
  readonly #topicOf: Record<string, string>;
  readonly #names: Record<string, Text>;

  constructor(list: readonly AppModule[], schema: Schema) {
    this.list = list;
    this.schema = schema;
    this.#names = merge('id', list.map((m) => ({ [m.id]: m.name })));
    this.ports = merge<unknown>('puerto', list.map((m) => m.provides ?? {})) as Partial<Ports>;
    this.tables = Object.values(merge('tabla', list.flatMap((m) => m.tables).map((t) => ({ [t.name]: t }))));
    this.invitations = merge('invitación', list.map((m) => m.invitations ?? {}));
    this.activity = merge('actividad', list.map((m) => m.activity ?? {}));
    const topics = merge<readonly string[]>('tipo de aviso', [CORE_TOPICS, ...list.map((m) => m.topics ?? {})]);
    this.topics = Object.keys(topics);
    this.#topicOf = merge('aviso', Object.entries(topics).map(([topic, kinds]) => Object.fromEntries(kinds.map((k) => [k, topic]))));
    this.reports = merge('denuncia', list.map((m) => m.reports ?? {}));
  }

  /** null: ese aviso no se puede desactivar. */
  topicOf(kind: string): string | null {
    return this.#topicOf[kind] ?? null;
  }

  nameOf(id: string): Text {
    return this.#names[id] ?? (() => id);
  }
}
