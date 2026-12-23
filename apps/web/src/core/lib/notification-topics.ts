import type { NotificationSettings, NotificationTopicRequest } from '@colegas/shared';
import { handleError } from './ui.ts';

type Call = (method: 'GET' | 'PUT', body?: NotificationTopicRequest) => Promise<unknown>;

/** Conecta los interruptores de NotificationTopics.astro. Devuelve la función que los carga. */
export function bindTopics(call: Call): () => Promise<void> {
  const inputs = [...document.querySelectorAll<HTMLInputElement>('[data-topic]')];
  for (const input of inputs) {
    input.addEventListener('change', async () => {
      const enabled = input.checked;
      input.disabled = true;
      try {
        await call('PUT', { topic: input.dataset['topic']!, enabled });
      } catch (err) {
        input.checked = !enabled;
        handleError(err);
      }
      input.disabled = false;
    });
  }
  return async () => {
    try {
      const { topics } = (await call('GET')) as NotificationSettings;
      for (const input of inputs) {
        input.checked = topics[input.dataset['topic']!] ?? true;
        input.disabled = false;
      }
    } catch (err) {
      handleError(err);
    }
  };
}
