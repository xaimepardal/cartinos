import { firstPeriod, type ProductDetail, type PurgeProductRequest } from '@colegas/shared/subs';
import { $, api, confirmDialog, handleError, HttpError, monthLabel, toast } from '../../core/lib/ui.ts';

type Archived = { id: number; name: string; billingDay: number };

/** Confirma y desarchiva (regla 24). Devuelve el detalle nuevo o null si se canceló o falló. */
export async function unarchiveProduct(p: Archived): Promise<ProductDetail | null> {
  const from = monthLabel(firstPeriod(new Date(), p.billingDay));
  $('#unarchive-body').textContent =
    `«${p.name}» volverá xerar cargos dende o próximo día de pagamento (${from}). Os meses que estivo arquivado non se cobran. Avisarase aos participantes.`;
  if (!(await confirmDialog($<HTMLDialogElement>('#unarchive-dialog')))) return null;
  try {
    const detail = await api<ProductDetail>('POST', `/products/${p.id}/unarchive`);
    toast(`«${p.name}» desarquivado`);
    return detail;
  } catch (err) {
    if (err instanceof HttpError && err.code === 'not_archived') toast('Este produto xa non está arquivado');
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
  $('#purge-body').textContent = `Eliminarase «${p.name}» con todo o seu historial de cargos e pagamentos. Non se pode desfacer.`;
  $('#purge-support').textContent = `Escribe «${p.name}» tal cal (maiúsculas incluídas).`;
  const input = purgeInput();
  input.value = '';
  $<HTMLButtonElement>('#purge-ok').disabled = true;
  const confirmed = confirmDialog(purgeDialog());
  input.focus();
  if (!(await confirmed)) return false;
  try {
    await api<void>('POST', `/products/${p.id}/purge`, { name: p.name } satisfies PurgeProductRequest);
    toast(`«${p.name}» eliminado`);
    return true;
  } catch (err) {
    if (err instanceof HttpError && err.code === 'has_debt') toast('Non se pode eliminar: queda débeda pendente');
    else if (err instanceof HttpError && err.code === 'has_refund') toast('Non se pode eliminar: queda saldo a favor por devolver');
    else if (err instanceof HttpError && err.code === 'not_archived') toast('Só se poden eliminar produtos arquivados');
    else if (err instanceof HttpError && err.code === 'name_mismatch') toast('O nome non coincide');
    else handleError(err);
    return false;
  }
}
