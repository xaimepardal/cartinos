import { messages, type Texts } from './i18n.ts';

export const texts = {
  '3–24 caracteres: letras minúsculas, números, "_", "." ou "-".': ['3–24 caracteres: letras minúsculas, números, "_", "." o "-".', '3–24 characters: lowercase letters, numbers, "_", "." or "-".'],
  'Escribe un email válido.': ['Escribe un email válido.', 'Enter a valid email.'],
  'Destinatarios non válidos.': ['Destinatarios no válidos.', 'Invalid recipients.'],
  'O título ten que ter de 1 a {n} caracteres.': ['El título debe tener de 1 a {n} caracteres.', 'The title must be 1 to {n} characters long.'],
  'O texto ten que ter de 1 a {n} caracteres.': ['El texto debe tener de 1 a {n} caracteres.', 'The text must be 1 to {n} characters long.'],
  'Acoso ou ameazas': ['Acoso o amenazas', 'Harassment or threats'],
  'Odio ou discriminación': ['Odio o discriminación', 'Hate or discrimination'],
  'Contido sexual ou violento': ['Contenido sexual o violento', 'Sexual or violent content'],
  'Risco para menores': ['Riesgo para menores', 'Risk to minors'],
  'Datos persoais doutra persoa': ['Datos personales de otra persona', 'Someone else’s personal data'],
  'Engano ou suplantación': ['Engaño o suplantación', 'Fraud or impersonation'],
  'Outro contido ilegal': ['Otro contenido ilegal', 'Other illegal content'],
  'Outro motivo': ['Otro motivo', 'Another reason'],
} as const satisfies Texts;

export const msg = messages(texts);
