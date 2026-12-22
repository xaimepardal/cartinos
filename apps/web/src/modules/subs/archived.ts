import { firstPeriod, type ProductDetail, type PurgeProductRequest } from '@colegas/shared/subs';
import { $, api, confirmDialog, handleError, HttpError, monthLabel, toast } from '../../core/lib/ui.ts';
import { tr } from './i18n.ts';

type Archived = { id: number; name: string; billingDay: number };

/** Confirma y desarchiva (regla 24). Devuelve el detalle nuevo o null si se canceló o falló. */
export async function unarchiveProduct(p: Archived): Promise<ProductDetail | null> {
  const from = monthLabel(firstPeriod(new Date(), p.billingDay));
  $('#unarchive-body').textContent =
    tr('«{name}» volverá xerar cargos dende o próximo día de pagamento ({from}). Os meses que estivo arquivado non se cobran. Avisarase aos participantes.', { name: p.name, from });
  if (!(await confirmDialog($<HTMLDialogElement>('#unarchive-dialog')))) return null;
  try {
    const detail = await api<ProductDetail>('POST', `/products/${p.id}/unarchive`);
    toast(tr('«{name}» desarquivado', { name: p.name }));
    return detail;
  } catch (err) {
    if (err instanceof HttpError && err.code === 'not_archived') toast(tr('Este produto xa non está arquivado'));
    else handleError(err);
    return null;
  }
}

const purgeDialog = () => $<HTMLDialogElement>('#purge-dialog');
const purgeInput = () => $<HTMLInputElement>('#purge-name');
let target = '';

/** Engancha los eventos del diálogo de borrado (una vez por página). */
export function initPurgeDialog(): void {
  const input = purgeInput();
  const ok = $<HTMLButtonElement>('#purge-ok');
  input.addEventListener('input', () => {
    ok.disabled = input.value !== target;
  });
  input.addEventListener('keydown', (e) => {
    // Enter enviaría el formulario con el primer botón (Cancelar): solo confirma si el nombre coincide.
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!ok.disabled) purgeDialog().close('confirm');
  });
}

/** Pide escribir el nombre exacto y borra. true si se borró. */
export async function purgeProduct(p: Archived): Promise<boolean> {
  target = p.name;
  $('#purge-body').textContent = tr('Eliminarase «{name}» con todo o seu historial de cargos e pagamentos. Non se pode desfacer.', { name: p.name });
  $('#purge-support').textContent = tr('Escribe «{name}» tal cal (maiúsculas incluídas).', { name: p.name });
  const input = purgeInput();
  input.value = '';
  $<HTMLButtonElement>('#purge-ok').disabled = true;
  const confirmed = confirmDialog(purgeDialog());
  input.focus();
  if (!(await confirmed)) return false;
  try {
    await api<void>('POST', `/products/${p.id}/purge`, { name: p.name } satisfies PurgeProductRequest);
    toast(tr('«{name}» eliminado', { name: p.name }));
    return true;
  } catch (err) {
    if (err instanceof HttpError && err.code === 'has_debt') toast(tr('Non se pode eliminar: queda débeda pendente'));
    else if (err instanceof HttpError && err.code === 'has_refund') toast(tr('Non se pode eliminar: queda saldo a favor por devolver'));
    else if (err instanceof HttpError && err.code === 'not_archived') toast(tr('Só se poden eliminar produtos arquivados'));
    else if (err instanceof HttpError && err.code === 'name_mismatch') toast(tr('O nome non coincide'));
    else handleError(err);
    return false;
  }
}
