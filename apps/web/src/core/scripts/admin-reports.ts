import { REPORT_REASONS, type AdminReport, type AdminReportListResponse, type ReportOutcome } from '@colegas/shared';
import { adminApi, ask } from '../lib/admin.ts';
import type { WebModule } from '../lib/module.ts';
import { $, h, handleError, parseServerDate, relativeTime, toast } from '../lib/ui.ts';

const OUTCOME: Record<ReportOutcome, string> = { dismissed: 'Sen medidas', removed: 'Contido retirado', actioned: 'Con medidas' };

/** Pestana Denuncias (regra 37). */
export function initReports(modules: readonly WebModule[]): void {
  const types: Record<string, string> = Object.assign({ user: 'Persoa' }, ...modules.map((m) => m.reports));
  async function resolve(r: AdminReport, outcome: ReportOutcome, title: string, body: string, ok: string): Promise<void> {
    if (!(await ask(title, body, ok, outcome === 'removed'))) return;
    try {
      await adminApi('POST', `/reports/${r.id}/resolve`, { outcome });
      toast('Denuncia revisada');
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
      r.url && h('a', { class: 'btn btn--text', href: r.url }, 'Abrir'),
      h('a', { class: 'btn btn--text', href: `/usuario?id=${r.author.id}` }, `Ver a ${r.author.username}`),
      r.type !== 'user' && button('Retirar contido', 'btn--danger', () => resolve(r, 'removed', `Retirar «${r.label}»?`,
        'Bórranse o texto e as imaxes ou o ticket; os importes consérvanse. Avísase a quen o puxo e a quen o denunciou.', 'Retirar')),
      button('Tomei medidas', '', () => resolve(r, 'actioned', 'Pechar a denuncia?', 'Úsao despois de avisar, renomear ou desactivar a conta. Avísase a quen denunciou.', 'Pechar')),
      button('Sen medidas', '', () => resolve(r, 'dismissed', 'Pechar sen medidas?', 'Avísase a quen denunciou de que non incumpre as condicións.', 'Pechar')),
    ];
    return h('li', { class: r.outcome === null ? '' : 'list-item--settled' },
      h('div', { class: 'list-item' }, h('span', { class: 'list-item__content' },
        h('span', { class: 'list-item__title-row' },
          h('span', { class: 'list-item__headline' }, r.label),
          h('span', { class: 'chip chip--plain chip--small' }, types[r.type] ?? r.type),
          r.outcome && h('span', { class: 'chip chip--plain chip--small' }, OUTCOME[r.outcome])),
        line(`${REPORT_REASONS[r.reason]} · ${relativeTime(parseServerDate(r.createdAt))}`),
        r.type === 'user' ? null : line(`De ${r.author.username}`),
        line(`Denuncia de ${r.reporter.username}`),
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
