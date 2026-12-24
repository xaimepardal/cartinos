import type { Release, ReleaseSeenRequest } from '@colegas/shared';
import { lang } from '../lib/lang.ts';
import { releaseBody, releaseTitle } from '../lib/release.ts';
import { $, api, handleError } from '../lib/ui.ts';

/** Novedades de la versión anunciada (regla 44). Cerrarlas de cualquier forma cuenta como vistas. */
export async function showRelease(): Promise<void> {
  try {
    const release = await api<Release>('GET', '/release');
    const dialog = $<HTMLDialogElement>('#release-dialog');
    $('#release-title').textContent = releaseTitle(release);
    $('#release-body').replaceChildren(...releaseBody(release, lang));
    dialog.addEventListener('close', () => {
      api<void>('POST', '/me/release', { tag: release.tag } satisfies ReleaseSeenRequest).catch(handleError);
    }, { once: true });
    dialog.showModal();
  } catch (err) {
    handleError(err);
  }
}
