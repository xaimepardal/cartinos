import type { PotsAdminDetail } from '@colegas/shared/pots';
import { chip, fill, line, linkRow, people } from '../../core/lib/admin-user.ts';
import { iconSvg } from '../../core/lib/icons.ts';
import type { ModuleAdmin } from '../../core/lib/module.ts';
import { formatCents, h, svg } from '../../core/lib/ui.ts';
import { tr } from './i18n.ts';

export const potsAdmin: ModuleAdmin = {
  userPanel: () => ({
    render: ({ pots }: PotsAdminDetail) =>
      fill('#pot-list', pots.map((p) => linkRow(`/botes?id=${p.id}`, svg(iconSvg('savings')), p.name, p.isAdmin ? [chip(tr('Admin'), 'chip--success')] : [], [
        line(`${p.visibility === 'private' ? tr('Privado') : tr('Público')} · ${people(p.members)}`),
        p.balanceCents === 0 ? line(tr('En paz'))
          : line(p.balanceCents < 0 ? tr('Debe ') : tr('Débenlle '), h('span', { class: p.balanceCents < 0 ? 'amount-owe' : 'amount-owed' }, formatCents(Math.abs(p.balanceCents)))),
      ])), tr('Non está en ningún.')),
  }),
};
