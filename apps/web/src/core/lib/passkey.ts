import type { LoginResponse, Passkey, PasskeyChallengeResponse, PasskeyCreateRequest, PasskeyLoginRequest, PasskeyOptionsResponse, UserPublic } from '@colegas/shared';
import { api, HttpError } from './api.ts';
import { tr } from '../i18n.ts';

const encode = (b: ArrayBuffer): string =>
  btoa(Array.from(new Uint8Array(b), (x) => String.fromCharCode(x)).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const decode = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

export const passkeysSupported = (): boolean =>
  typeof PublicKeyCredential === 'function' && 'getPublicKey' in AuthenticatorAttestationResponse.prototype;

function deviceName(): string {
  const ua = navigator.userAgent;
  for (const [re, name] of [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS/, 'Mac'], [/Linux/, 'Linux']] as const) {
    if (re.test(ua)) return name;
  }
  return 'Passkey';
}

/** null si la persona cancela. */
export async function createPasskey(user: UserPublic): Promise<Passkey | null> {
  const { challenge, handle, exclude } = await api<PasskeyOptionsResponse>('POST', '/me/passkeys/options');
  let cred;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        challenge: decode(challenge),
        rp: { name: 'Colegas' },
        user: { id: new TextEncoder().encode(handle), name: user.username, displayName: user.username },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: exclude.map((id) => ({ type: 'public-key', id: decode(id) })),
      },
    }) as PublicKeyCredential | null;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') return null;
    if (err instanceof DOMException && err.name === 'InvalidStateError') throw new Error(tr('Este dispositivo xa ten unha passkey da túa conta.'));
    throw err;
  }
  if (!cred) return null;
  const res = cred.response as AuthenticatorAttestationResponse;
  const publicKey = res.getPublicKey();
  if (!publicKey) throw new Error(tr('Este dispositivo non admite passkeys compatibles.'));
  return api<Passkey>('POST', '/me/passkeys', {
    credentialId: encode(cred.rawId), publicKey: encode(publicKey), alg: res.getPublicKeyAlgorithm(),
    clientDataJSON: encode(res.clientDataJSON), authenticatorData: encode(res.getAuthenticatorData()), name: deviceName(),
  } satisfies PasskeyCreateRequest);
}

/** false si la persona cancela o no hay passkey en el dispositivo (el navegador no los distingue). */
export async function loginWithPasskey(): Promise<boolean> {
  const { challenge } = await api<PasskeyChallengeResponse>('POST', '/auth/passkey/options');
  let cred;
  try {
    cred = await navigator.credentials.get({ publicKey: { challenge: decode(challenge), userVerification: 'required' } }) as PublicKeyCredential | null;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') return false;
    throw err;
  }
  if (!cred) return false;
  const res = cred.response as AuthenticatorAssertionResponse;
  await api<LoginResponse>('POST', '/auth/passkey/login', {
    credentialId: encode(cred.rawId), clientDataJSON: encode(res.clientDataJSON), authenticatorData: encode(res.authenticatorData), signature: encode(res.signature),
  } satisfies PasskeyLoginRequest);
  return true;
}

export const passkeyErrorText = (err: unknown): string =>
  err instanceof HttpError || (err instanceof Error && !(err instanceof DOMException) && !(err instanceof TypeError)) ? err.message : tr('Non se puido usar a passkey.');

// ---- Paso entre páginas tras entrar con email ----

const TICKET = 'colegas.ticket';
const OFFER = 'colegas.offerPasskey';
const DISMISSED = 'colegas.passkeyDismissed';

export const saveTicket = (ticket: string): void => sessionStorage.setItem(TICKET, ticket);
export function takeTicket(): string | null {
  const t = sessionStorage.getItem(TICKET);
  sessionStorage.removeItem(TICKET);
  return t;
}

/** Tras entrar con email, el inicio ofrece crear una passkey (una vez por dispositivo si se rechaza). */
export const offerPasskeyNext = (): void => sessionStorage.setItem(OFFER, '1');
export function shouldOfferPasskey(): boolean {
  const offer = sessionStorage.getItem(OFFER) !== null && passkeysSupported() && localStorage.getItem(DISMISSED) === null;
  sessionStorage.removeItem(OFFER);
  return offer;
}
export const dismissPasskeyOffer = (): void => localStorage.setItem(DISMISSED, '1');
