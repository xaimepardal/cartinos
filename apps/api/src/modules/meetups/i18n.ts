import { messages, type Texts } from '@colegas/shared';

export const texts = {
  'Quedadas': ['Quedadas', 'Meetups'],
  '{user} invítate ao calendario «{name}»': ['{user} te invita al calendario «{name}»', '{user} invites you to the calendar “{name}”'],
  'Calendario non atopado.': ['Calendario no encontrado.', 'Calendar not found.'],
  'Usuario non válido.': ['Usuario no válido.', 'Invalid user.'],
  'Só podes cambiar os teus días e votos.': ['Solo puedes cambiar tus días y votos.', 'You can only change your own days and votes.'],
  'Só os administradores do calendario poden facelo.': ['Solo los administradores del calendario pueden hacerlo.', 'Only the calendar’s admins can do that.'],
  'Día non válido: dende hoxe e ata dous anos.': ['Día no válido: desde hoy y hasta dos años.', 'Invalid day: from today up to two years ahead.'],
  'Quedada non atopada.': ['Quedada no encontrada.', 'Meetup not found.'],
  'Mes non válido.': ['Mes no válido.', 'Invalid month.'],
  'isAdmin debe ser true ou false.': ['isAdmin debe ser true o false.', 'isAdmin must be true or false.'],
  'Non é membro do calendario.': ['No es miembro del calendario.', 'They aren’t a member of the calendar.'],
  'Ten que quedar polo menos un administrador.': ['Tiene que quedar al menos un administrador.', 'There must be at least one admin.'],
  'Ten que quedar polo menos un administrador: nomea outro antes.': [
    'Tiene que quedar al menos un administrador: nombra a otro antes.',
    'There must be at least one admin: appoint another one first.',
  ],
  'Estado non válido.': ['Estado no válido.', 'Invalid status.'],
  'De 1 a {n} días.': ['De 1 a {n} días.', '1 to {n} days.'],
  'Título de como moito {n} caracteres.': ['Título de como mucho {n} caracteres.', 'The title can be {n} characters long at most.'],
  'Quedada': ['Quedada', 'Meetup'],
  'Quedada proposta en «{name}»': ['Quedada propuesta en «{name}»', 'Meetup proposed in “{name}”'],
  '{user} propón «{title}» o {day}. Vas?': ['{user} propone «{title}» el {day}. ¿Vas?', '{user} suggests “{title}” on {day}. Are you in?'],
  'Só quen a propuxo ou un administrador pode borrala.': [
    'Solo quien la propuso o un administrador puede borrarla.',
    'Only whoever suggested it or an admin can delete it.',
  ],
  'Resposta non válida.': ['Respuesta no válida.', 'Invalid answer.'],
  'Crear un calendario': ['Crear un calendario', 'Create a calendar'],
  'Invitar a un calendario': ['Invitar a un calendario', 'Invite to a calendar'],
  'Marcar días libres ou ocupados': ['Marcar días libres u ocupados', 'Mark free or busy days'],
  'Propoñer unha quedada': ['Proponer una quedada', 'Suggest a meetup'],
  'Votar unha quedada': ['Votar una quedada', 'Vote on a meetup'],
  'Detalle dunha quedada': ['Detalle de una quedada', 'Meetup details'],
  'Calendarios sen quedadas propostas nos últimos 30 días': ['Calendarios sin quedadas propuestas en los últimos 30 días', 'Calendars with no meetups suggested in the last 30 days'],
} as const satisfies Texts;

export const msg = messages(texts);
