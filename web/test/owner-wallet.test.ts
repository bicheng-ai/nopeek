import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findWallets, toTestnet, type Found, type Provider } from '../src/owner/wallet.ts';

const announce = (target: EventTarget, uuid: string, name: string, provider: object) =>
  target.dispatchEvent(
    Object.assign(new Event('eip6963:announceProvider'), {
      detail: { info: { uuid, name, rdns: `x.${name}` }, provider },
    }),
  );
/** What the page was told, in order. */
function listen(page: EventTarget) {
  const told: Found[][] = [];
  findWallets(page, (wallets) => told.push(wallets));
  return { names: () => told.at(-1)!.map((w) => w.name), last: () => told.at(-1)! };
}

test('every wallet that announces itself is offered once, also one that comes late', () => {
  const page = new EventTarget();
  page.addEventListener('eip6963:requestProvider', () => announce(page, '1', 'MetaMask', { request() {} }));
  const wallets = listen(page);
  assert.deepEqual(wallets.names(), ['MetaMask']);
  announce(page, '2', 'Rabby', { request() {} });
  announce(page, '1', 'MetaMask', { request() {} });
  assert.deepEqual(wallets.names(), ['MetaMask', 'Rabby']);
});

test('an old wallet that only sets window.ethereum is found too, but not twice', () => {
  const ethereum = { request() {} };
  const page = Object.assign(new EventTarget(), { ethereum });
  const wallets = listen(page);
  assert.equal(wallets.last().length, 1);
  assert.equal(wallets.last()[0]!.provider, ethereum);
  announce(page, '1', 'MetaMask', ethereum);
  assert.deepEqual(wallets.names(), ['MetaMask']);
});

test('no wallet, and something on the page that only looks like one', () => {
  const page = Object.assign(new EventTarget(), { ethereum: {} });
  const wallets = listen(page);
  announce(page, '1', 'Broken', {});
  page.dispatchEvent(new Event('eip6963:announceProvider'));
  assert.deepEqual(wallets.last(), []);
});

/** A wallet that knows some chains and is on one of them. */
function provider(on: number, knows: number[], refuse?: string) {
  const asked: string[] = [];
  const self = {
    asked,
    async request({ method, params }: { method: string; params?: { chainId: string }[] }): Promise<unknown> {
      asked.push(method);
      const error = (code: number) => Object.assign(new Error('no'), { code });
      if (method === refuse) throw error(4001);
      if (method === 'eth_chainId') return `0x${on.toString(16)}`;
      const id = Number(params![0]!.chainId);
      if (method === 'wallet_addEthereumChain') knows.push(id);
      else if (!knows.includes(id)) throw error(-32603); // some wallets hide the 4902
      on = id;
      return null;
    },
  };
  return self as unknown as Provider & { asked: string[] };
}

test('a wallet on another chain is switched, and learns the chain first when it does not know it', async () => {
  const knows = provider(1, [1, 97]);
  await toTestnet(knows);
  assert.deepEqual(knows.asked, ['wallet_switchEthereumChain', 'eth_chainId']);
  const learns = provider(1, [1]);
  await toTestnet(learns);
  assert.deepEqual(learns.asked, ['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'eth_chainId']);
});

test('a person who does not want to switch is not asked a second question', async () => {
  const wallet = provider(1, [1, 97], 'wallet_switchEthereumChain');
  await assert.rejects(toTestnet(wallet), { code: 4001 });
  assert.deepEqual(wallet.asked, ['wallet_switchEthereumChain']);
});

test('a wallet that says yes and stays where it is: an error, not a success', async () => {
  const wallet = { request: async ({ method }: { method: string }) => (method === 'eth_chainId' ? '0x1' : null) };
  await assert.rejects(toTestnet(wallet as unknown as Provider), { name: 'ChainMismatchError' });
});
