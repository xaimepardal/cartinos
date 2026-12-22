import { REPORT_REASONS, type AdminReport, type AdminReportListResponse, type ReportOutcome } from '@colegas/shared';
import { adminApi, ask } from '../lib/admin.ts';
import { lang } from '../lib/lang.ts';
import type { WebModule } from '../lib/module.ts';
import { $, h, handleError, parseServerDate, relativeTime, toast } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

const OUTCOME: Record<ReportOutcome, string> = { dismissed: tr('Sen medidas'), removed: tr('Contido retirado'), actioned: tr('Con medidas') };

/** Pestana Denuncias (regra 37). */
export function initReports(modules: readonly WebModule[]): void {
  const types: Record<string, string> = Object.assign({ user: tr('Persoa') }, ...modules.map((m) => m.reports));
  async function resolve(r: AdminReport, outcome: ReportOutcome, title: string, body: string, ok: string): Promise<void> {
    if (!(await ask(title, body, ok, outcome === 'removed'))) return;
    try {
      await adminApi('POST', `/reports/${r.id}/resolve`, { outcome });
      toast(tr('Denuncia revisada'));
    } catch (err) {
      handleError(err);
    }
    await load();
  }

  function item(r: AdminReport): HTMLLIElement {
    const button = (label: string, cls: string, fn: () => unknown) => {
      const b = h('button', { type: 'button', class: `btn btn--text ${cls}` }, label);
      b.addEventListener('click', () => void fn());
      return b;
    };
    const line = (text: string) => h('span', { class: 'list-item__supporting' }, text);
    const actions = r.outcome !== null ? [] : [
      r.url && h('a', { class: 'btn btn--text', href: r.url }, tr('Abrir')),
      h('a', { class: 'btn btn--text', href: `/usuario?id=${r.author.id}` }, tr('Ver a {user}', { user: r.author.username })),
      r.type !== 'user' && button(tr('Retirar contido'), 'btn--danger', () => resolve(r, 'removed', tr('Retirar «{label}»?', { label: r.label }),
        tr('Bórranse o texto e as imaxes ou o ticket; os importes consérvanse. Avísase a quen o puxo e a quen o denunciou.'), tr('Retirar'))),
      button(tr('Tomei medidas'), '', () => resolve(r, 'actioned', tr('Pechar a denuncia?'), tr('Úsao despois de avisar, renomear ou desactivar a conta. Avísase a quen denunciou.'), tr('Pechar'))),
      button(tr('Sen medidas'), '', () => resolve(r, 'dismissed', tr('Pechar sen medidas?'), tr('Avísase a quen denunciou de que non incumpre as condicións.'), tr('Pechar'))),
    ];
    return h('li', { class: r.outcome === null ? '' : 'list-item--settled' },
      h('div', { class: 'list-item' }, h('span', { class: 'list-item__content' },
        h('span', { class: 'list-item__title-row' },
          h('span', { class: 'list-item__headline' }, r.label),
          h('span', { class: 'chip chip--plain chip--small' }, types[r.type] ?? r.type),
          r.outcome && h('span', { class: 'chip chip--plain chip--small' }, OUTCOME[r.outcome])),
        line(`${REPORT_REASONS[r.reason](lang)} · ${relativeTime(parseServerDate(r.createdAt))}`),
        r.type === 'user' ? null : line(tr('De {user}', { user: r.author.username })),
        line(tr('Denuncia de {user}', { user: r.reporter.username })),
        r.details ? h('span', { class: 'list-item__supporting notification__message' }, `«${r.details}»`) : null)),
      actions.length > 0 && h('div', { class: 'backup-item__actions' }, ...actions));
  }

  async function load(): Promise<void> {
    try {
      const { reports } = await adminApi<AdminReportListResponse>('GET', '/reports');
      $('#report-list').replaceChildren(...reports.map(item));
      $('#report-list').hidden = reports.length === 0;
      $('#reports-empty').hidden = reports.length > 0;
    } catch (err) {
      handleError(err);
    } finally {
      $('#reports-loading').hidden = true;
    }
  }
  void load();
}
