// Invitación abierta sin sesión: se retoma al entrar, aunque el enlace del email abra otra pestaña.
const KEY = 'colegas.invite';
const MAX_AGE_MS = 24 * 3600_000;

export const saveInvite = (token: string): void => localStorage.setItem(KEY, JSON.stringify({ token, at: Date.now() }));

export function takeInvite(): string | null {
  const saved = localStorage.getItem(KEY);
  localStorage.removeItem(KEY);
  if (!saved) return null;
  const { token, at } = JSON.parse(saved) as { token: string; at: number };
  return Date.now() - at < MAX_AGE_MS ? token : null;
}
