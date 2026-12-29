// "Two bills. One is fake.": the visitor gets the two bills that Claude got (evidence/fooled-agent.json), then sees
// what came out of it. test/bills.test.ts compares the page with that record.
import { onLang, t } from '../i18n.ts';
import './bills.css';

export function startBills() {
  const section = document.querySelector<HTMLElement>('#bills')!;
  const st = section.querySelector<HTMLElement>('.st')!;
  let found: boolean | undefined;
  const words = () => {
    const w = t().bills;
    st.textContent = found === undefined ? w.ask : found ? w.right : w.wrong;
    // Seen on the bill, and said here as well: the bills come before this line.
    if (found !== undefined)
      st.append(Object.assign(document.createElement('span'), { className: 'sr', textContent: ` ${w.held}` }));
  };
  for (const pick of section.querySelectorAll<HTMLButtonElement>('.pick'))
    pick.onclick = () => {
      found = !!pick.closest('[data-false]');
      section.classList.add('answered');
      words();
      st.focus({ preventScroll: true }); // the button is gone: the answer is read out, and Tab goes on from there
      // Where the no lands, and the answer with it: beside each other the whole section fits.
      const fits = section.offsetHeight <= innerHeight;
      (fits ? section : section.querySelector('[data-false]')!).scrollIntoView({ block: 'nearest' });
    };
  section.classList.remove('answered');
  onLang(words);
}
