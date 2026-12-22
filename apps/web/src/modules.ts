// Los módulos de la web, en el orden de la navegación.
import type { WebModule } from './core/lib/module.ts';
import { meetups } from './modules/meetups/module.ts';
import { pots } from './modules/pots/module.ts';
import { subs } from './modules/subs/module.ts';

export const MODULES: readonly WebModule[] = [subs, meetups, pots];
