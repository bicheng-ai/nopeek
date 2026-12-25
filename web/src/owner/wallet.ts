// Finding the wallets in this browser (EIP-6963, or the older window.ethereum) and moving one to BSC testnet.
import type { EIP1193Provider } from 'viem';

export type Provider = EIP1193Provider;
export interface Found {
  /** Written by the wallet itself. Empty for one that has not said. */
  name: string;
  /** Its name for programs, to find it again after a reload. */
  rdns: string;
  provider: Provider;
}

/** Listens from now on. `found` gets the whole list at once, and again each time a wallet speaks up late. */
export function findWallets(page: EventTarget & { ethereum?: unknown }, found: (wallets: Found[]) => void) {
  const wallets = new Map<string, Found>();
  const works = (x: unknown): x is Provider => typeof (x as Provider | undefined)?.request === 'function';
  const say = () =>
    found(
      wallets.size > 0 || !works(page.ethereum)
        ? [...wallets.values()]
        : [{ name: '', rdns: '', provider: page.ethereum }],
    );
  page.addEventListener('eip6963:announceProvider', (event) => {
    const { info, provider } =
      (event as CustomEvent<{ info: { uuid: string; name: string; rdns: string }; provider: unknown }>).detail ?? {};
    if (!info || !works(provider)) return;
    wallets.set(info.uuid, { name: String(info.name), rdns: String(info.rdns), provider });
    say();
  });
  page.dispatchEvent(new Event('eip6963:requestProvider'));
  say();
}

export const CHAIN_ID = 97;
const HEX_ID = '0x61';
const BSC_TESTNET = {
  chainId: HEX_ID,
  chainName: 'BNB Smart Chain Testnet',
  nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: ['https://bsc-testnet-dataseed.bnbchain.org'],
  blockExplorerUrls: ['https://testnet.bscscan.com'],
} as const;

export const isTestnet = async (wallet: Provider) =>
  Number(await wallet.request({ method: 'eth_chainId' })) === CHAIN_ID;

/** Asks the person to switch, and to add the chain when the wallet does not know it. */
export async function toTestnet(wallet: Provider) {
  try {
    await wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: HEX_ID }] });
  } catch (e) {
    if ((e as { code?: number }).code === 4001) throw e;
    // 4902 is "unknown chain", but some wallets give another number: adding a chain that is there does no harm.
    const { rpcUrls, blockExplorerUrls, ...rest } = BSC_TESTNET;
    const params = { ...rest, rpcUrls: [...rpcUrls], blockExplorerUrls: [...blockExplorerUrls] };
    await wallet.request({ method: 'wallet_addEthereumChain', params: [params] });
  }
  if (!(await isTestnet(wallet)))
    throw Object.assign(new Error('The wallet is still on another chain'), { name: 'ChainMismatchError' });
}
