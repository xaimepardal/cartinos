// Lo que un módulo aporta a la web común (src/modules.ts). Solo datos: se importa también al compilar las páginas.
import type { AdminUser, AdminUserDetail } from '@colegas/shared';
import type { IconName } from './icons.ts';
import type { UserPage } from './admin-user.ts';

export type TopicText = { label: string; hint: string };

export type WebModule = {
  id: string;
  /** Entrada de la navegación principal; `section`: rutas en las que aparece como activa. */
  nav: { href: string; label: string; icon: IconName; section: RegExp };
  /** Por `kind` del aviso. */
  notificationIcons: Record<string, IconName>;
  /** Tipos de aviso configurables (regla 42), en el orden en que se muestran. */
  topics: Record<string, TopicText>;
  /** Por `type` de la invitación. */
  invitations: Record<string, {
    /** «invítate …» */
    to: string;
    /** Línea adicional; `mine`: la ve el invitado (si no, un administrador). */
    details?: (invitation: any, mine: boolean) => string;
  }>;
  /** Nombre de cada `type` de denuncia. */
  reports: Record<string, string>;
  /** Entradas del perfil. */
  profile?: { href: string; icon: IconName; label: string; hint: string }[];
};

/** Lo que un módulo aporta al panel de administración (src/modules-admin.ts). */
export type ModuleAdmin = {
  /** Resumen de cada usuario: `u` lleva los campos del módulo. */
  userLine?: (u: AdminUser & any) => HTMLElement;
  userFilters?: { label: string; test: (u: AdminUser & any) => boolean }[];
  /** Conecta en /usuario el componente del módulo. */
  userPanel?: (page: UserPage) => {
    /** Con cada carga de la ficha. */
    render: (data: AdminUserDetail & any) => void;
    /** Al abrir cada pestaña. */
    tabs?: Record<string, () => unknown>;
  };
};
