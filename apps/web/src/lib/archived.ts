import { firstPeriod, type ProductDetail, type PurgeProductRequest } from '@cartinos/shared';
import { $, api, confirmDialog, handleError, HttpError, monthLabel, toast } from './ui.ts';

type Archived = { id: number; name: string; billingDay: number };

/** Confirma y desarchiva (regla 24). Devuelve el detalle nuevo o null si se canceló o falló. */
export async function unarchiveProduct(p: Archived): Promise<ProductDetail | null> {
  const from = monthLabel(firstPeriod(new Date(), p.billingDay));
  $('#unarchive-body').textContent =
    `«${p.name}» volverá a generar cargos desde el próximo día de pago (${from}). Los meses que ha estado archivado no se cobran. Se avisará a los participantes.`;
  if (!(await confirmDialog($<HTMLDialogElement>('#unarchive-dialog')))) return null;
  try {
    const detail = await api<ProductDetail>('POST', `/products/${p.id}/unarchive`);
    toast(`«${p.name}» desarchivado`);
    return detail;
  } catch (err) {
    if (err instanceof HttpError && err.code === 'not_archived') toast('Este producto ya no está archivado');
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
  $('#purge-body').textContent = `Se borrará «${p.name}» con todo su historial de cargos y pagos. No se puede deshacer.`;
  $('#purge-support').textContent = `Escribe «${p.name}» tal cual (mayúsculas incluidas).`;
  const input = purgeInput();
  input.value = '';
  $<HTMLButtonElement>('#purge-ok').disabled = true;
  const confirmed = confirmDialog(purgeDialog());
  input.focus();
  if (!(await confirmed)) return false;
  try {
    await api<void>('POST', `/products/${p.id}/purge`, { name: p.name } satisfies PurgeProductRequest);
    toast(`«${p.name}» borrado`);
    return true;
  } catch (err) {
    if (err instanceof HttpError && err.code === 'has_debt') toast('No se puede borrar: queda deuda pendiente');
    else if (err instanceof HttpError && err.code === 'not_archived') toast('Solo se pueden borrar productos archivados');
    else if (err instanceof HttpError && err.code === 'name_mismatch') toast('El nombre no coincide');
    else handleError(err);
    return false;
  }
}
