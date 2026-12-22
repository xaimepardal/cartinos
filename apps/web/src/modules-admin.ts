import type { ModuleAdmin } from './core/lib/module.ts';
import { meetupsAdmin } from './modules/meetups/admin.ts';
import { potsAdmin } from './modules/pots/admin.ts';
import { subsAdmin } from './modules/subs/admin.ts';

export const ADMIN: readonly ModuleAdmin[] = [subsAdmin, potsAdmin, meetupsAdmin];
