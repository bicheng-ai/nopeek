// The close: what everyone can see, what this cannot do yet, and the contract itself.
import { onLang, t } from '../i18n.ts';
import record from '../record.json' with { type: 'json' };
import './rest.css';

export function startRest() {
  const $ = <E extends Element>(s: string) => document.querySelector<E>(s)!;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, textContent: string) =>
    Object.assign(document.createElement(tag), { textContent });
  const link = $<HTMLAnchorElement>('#contract');
  // Letter by letter round the ring, with one empty place at the top where it starts and ends.
  const step = 360 / (record.agentBudget.length + 1);
  $('#engraved').innerHTML = [...record.agentBudget]
    .map((c, i) => `<text transform="rotate(${((i + 1) * step).toFixed(2)})" y="-.695">${c}</text>`)
    .join('');
  onLang(() => {
    const w = t().rest;
    $('#public').replaceChildren(...w.pub.map((x) => make('li', x)));
    $('#limits').replaceChildren(...w.lim.map((x) => make('li', x)));
    link.ariaLabel = w.goLabel(record.agentBudget);
  });
}
