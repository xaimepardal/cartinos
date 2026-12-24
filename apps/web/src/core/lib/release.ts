import { parseMarkdown, releaseText, type Block, type Inline, type Lang, type Release } from '@colegas/shared';
import { h } from './ui.ts';
import { tr } from '../i18n.ts';

const inline = ({ text, bold, code, href }: Inline): Node | string => {
  const node = code ? h('code', null, text) : text;
  const link = href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, node) : node;
  return bold ? h('strong', null, link) : link;
};

function block(b: Block): HTMLElement {
  if (b.type === 'list') return h(b.ordered ? 'ol' : 'ul', null, ...b.items.map((item) => h('li', null, ...item.map(inline))));
  return h(b.type === 'heading' ? 'h3' : 'p', null, ...b.content.map(inline));
}

export const releaseTitle = ({ tag }: Release): string => tr('Novidades da versión {version}', { version: tag.replace(/^v(?=\d)/i, '') });

export const releaseBody = ({ body }: Release, lang: Lang): HTMLElement[] => parseMarkdown(releaseText(body, lang)).map(block);
