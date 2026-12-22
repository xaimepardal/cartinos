// Comunicación entre módulos: un módulo publica un puerto (`provides`) y los demás lo usan en `ctx.modules.ports`, sin importarse.
// Puede no estar (módulo desactivado). Por los puertos viajan datos, nunca textos para el usuario.
import type { ChargesPort } from './charges.ts';

export type Ports = { charges: ChargesPort };
