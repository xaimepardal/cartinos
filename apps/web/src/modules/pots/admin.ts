import { formatCents } from '@colegas/shared';
import type { PotsAdminDetail } from '@colegas/shared/pots';
import { chip, fill, line, linkRow, people } from '../../core/lib/admin-user.ts';
import { iconSvg } from '../../core/lib/icons.ts';
import type { ModuleAdmin } from '../../core/lib/module.ts';
import { h, svg } from '../../core/lib/ui.ts';

export const potsAdmin: ModuleAdmin = {
  userPanel: () => ({
    render: ({ pots }: PotsAdminDetail) =>
      fill('#pot-list', pots.map((p) => linkRow(`/botes?id=${p.id}`, svg(iconSvg('savings')), p.name, p.isAdmin ? [chip('Admin', 'chip--success')] : [], [
        line(`${p.visibility === 'private' ? 'Privado' : 'Público'} · ${people(p.members)}`),
        p.balanceCents === 0 ? line('En paz')
          : line(p.balanceCents < 0 ? 'Debe ' : 'Débenlle ', h('span', { class: p.balanceCents < 0 ? 'amount-owe' : 'amount-owed' }, formatCents(Math.abs(p.balanceCents)))),
      ])), 'Non está en ningún.'),
  }),
};
