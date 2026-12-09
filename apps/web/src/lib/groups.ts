import type { UserPublic } from '@cartinos/shared';
import { h, userAvatar } from './ui.ts';

/** Avatares solapados; a partir de `max`, un círculo "+N". */
export function avatarStack(users: UserPublic[], max = 4): HTMLSpanElement {
  const shown = users.slice(0, users.length > max ? max - 1 : max);
  const rest = users.length - shown.length;
  const stack = h(
    'span',
    { class: 'avatar-stack', role: 'img', 'aria-label': users.map((u) => u.username).join(', ') },
    ...shown.map((u) => userAvatar(u, 'avatar--sm')),
  );
  if (rest > 0) stack.append(h('span', { class: 'avatar avatar--sm avatar-stack__more', 'aria-hidden': 'true' }, `+${rest}`));
  return stack;
}
