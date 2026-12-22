// Los módulos activos. Añadir uno: su carpeta en modules/, su migración y una línea aquí (docs/arquitectura.md).
import { Registry, type AppModule } from './core/module.ts';
import { meetups } from './modules/meetups/index.ts';
import { pots } from './modules/pots/index.ts';
import { subs } from './modules/subs/index.ts';
import * as schema from './schema.ts';

/** En orden de inserción de sus tablas: pot_expenses apunta a charges. */
export const MODULES: readonly AppModule[] = [subs, pots, meetups];

export const createRegistry = (list = MODULES): Registry => new Registry(list, schema);
