// Regla 44: diálogo «Anunciar versión» de /admin.
import { LANGS, releaseLangs, type AdminReleaseResponse, type AnnounceReleaseRequest, type Lang } from '@colegas/shared';
import { adminApi } from '../lib/admin.ts';
import { lang } from '../lib/lang.ts';
import { releaseBody, releaseTitle } from '../lib/release.ts';
import { $, h, HttpError, toast } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

const NAMES: Record<Lang, string> = { gl: 'Galego', es: 'Español', en: 'English' };
const STATUS: Record<AdminReleaseResponse['status'], string> = {
  new: tr('Aínda non a anunciaches. Cada usuario verá isto unha vez, ao entrar.'),
  changed: tr('Xa está anunciada, pero o texto cambiou en GitHub. Quen xa a viu non a verá outra vez.'),
  announced: tr('Xa está anunciada con este texto.'),
};

const dialog = $<HTMLDialogElement>('#announce-dialog');
const status = $('#announce-status');
const langs = $('#announce-langs');
const preview = $('#announce-preview');
const edit = $<HTMLAnchorElement>('#announce-edit');
const reload = $<HTMLButtonElement>('#announce-reload');
const submit = $<HTMLButtonElement>('#announce-submit');
let current: AdminReleaseResponse | null = null;
let shown: Lang = lang;

function render(): void {
  preview.hidden = langs.hidden = edit.hidden = current === null;
  submit.disabled = current === null || current.status === 'announced';
  submit.textContent = current?.status === 'changed' ? tr('Actualizar o texto') : tr('Anunciar');
  if (!current) return;
  const { release, url } = current;
  const own = releaseLangs(release.body);
  const missing = LANGS.filter((l) => !own.includes(l)).map((l) => NAMES[l]);
  status.textContent = [
    STATUS[current.status],
    own.length === 0 ? tr('Non ten apartados por idioma: todos verán o mesmo texto.')
      : missing.length > 0 ? tr('Falta o apartado de: {langs}.', { langs: missing.join(', ') }) : '',
  ].join(' ').trim();
  edit.href = url;
  langs.hidden = own.length === 0;
  langs.replaceChildren(...LANGS.map((l) => {
    const b = h('button', { type: 'button', class: 'chip chip--plain chip--action', 'aria-pressed': String(l === shown) }, NAMES[l]);
    b.addEventListener('click', () => {
      shown = l;
      render();
    });
    return b;
  }));
  $('#announce-version').textContent = releaseTitle(release);
  $('#announce-body').replaceChildren(...releaseBody(release, shown));
}

async function load(): Promise<void> {
  current = null;
  render();
  status.textContent = tr('Cargando…');
  reload.disabled = true;
  try {
    current = await adminApi<AdminReleaseResponse>('GET', '/release');
    render();
  } catch (err) {
    status.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    reload.disabled = false;
  }
}

$('#announce-open').addEventListener('click', () => {
  dialog.showModal();
  void load();
});
$('#announce-cancel').addEventListener('click', () => dialog.close());
reload.addEventListener('click', () => void load());
submit.addEventListener('click', async () => {
  if (!current) return;
  const { version, status: before } = current;
  submit.disabled = true;
  try {
    await adminApi<void>('POST', '/release', { version } satisfies AnnounceReleaseRequest);
    dialog.close();
    toast(before === 'changed' ? tr('Texto actualizado') : tr('Versión anunciada'));
  } catch (err) {
    submit.disabled = false;
    toast(err instanceof Error ? err.message : String(err));
    if (err instanceof HttpError && err.code === 'release_changed') await load();
  }
});
