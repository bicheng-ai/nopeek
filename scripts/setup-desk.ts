// Sets up GuestDesk on BSC testnet, so that website visitors can use the demo without a wallet: deploy, open and fund the
// demo account in AgentBudget, set its limits, put the gas deposit into the entry point, open the desk.
// Run from the repository root: npx hardhat run --network bscTestnet --build-profile production scripts/setup-desk.ts
// Needs the owner key in .env. Finished steps are in evidence/guest-desk.json and are skipped the next time. A step that
// was sent but not written down before a crash runs twice: that opens an empty account, adds test money or adds deposit.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { approveContract, confidentialTransferAndCallContract, wrapContract, type Address } from '@zama-fhe/sdk';
import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';
import hre from 'hardhat';
import { encodeAbiParameters, encodeFunctionData, parseAbi, parseEther, type Hex, type TransactionReceipt } from 'viem';
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction';

import { BUDGET, budget, budgetAbi, encrypt, eventArgs, party, publicClient, send, type Call } from './agent-pay.ts';

const TOKEN: Address = '0xbD875FBC6048461f703691793049Da082CeF9e78'; // official cUSDCMock
const USDC: Address = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC'; // official USDCMock: anyone can mint
const VENDOR: Address = '0x71051344efC0F461a9177eC0E8fd9d7041daD9f2'; // our test wallet: the thief's friend on the page

const PER_TX_CAP = 50_000_000n; // 6 decimals
const HOLD_THRESHOLD = 10_000_000n;
const HOLD = 3600; // seconds: time enough to read the page before anyone can release the payment
const PAYS_PER_DAY = 40n;
const FUND = 1_000_000_000_000n; // 1,000,000 USDC, the most one mint gives: 500 days of 40 payments of 50
const MAX_FEE = 100_000_000n; // 0.1 gwei. The bundler asked for 0.05 in December 2026
const DEPOSIT = parseEther('0.05'); // an operation costs at most 0.000275, a normal visit about 0.0001

if (hre.globalOptions.buildProfile !== 'production') throw new Error('Run with --build-profile production');

// The desk is bound to its AgentBudget for good. Only the repaired one refuses the handles of a lying token.
if (!budgetAbi.some((item) => item.type === 'error' && item.name === 'NotTokenHandle'))
  throw new Error('ignition/deployments/chain-97 is still the old AgentBudget: deploy the new one first');
const { ignition, networkName } = await hre.network.create();
// Everything below sends to the testnet whatever this says: without it the desk would be on a simulated chain.
if (networkName !== 'bscTestnet') throw new Error('Run with --network bscTestnet');

const owner = party('owner');
// Its own deployment folder per AgentBudget: the journal there continues a deployment that was interrupted.
const { desk } = await ignition.deploy(
  buildModule('GuestDeskModule', (m) => ({ desk: m.contract('GuestDesk', [entryPoint07Address, BUDGET]) })),
  { deploymentId: `guest-desk-${BUDGET}` },
);

type Evidence = { guestDesk: Address; accountId?: string; transactions: Record<string, Hex> } & Record<string, unknown>;
const FILE = join(import.meta.dirname, '../evidence/guest-desk.json');
const earlier = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Evidence) : undefined;
const evidence: Evidence =
  earlier?.guestDesk === desk.address
    ? earlier
    : {
        network: 'BSC testnet',
        chainId: 97,
        guestDesk: desk.address,
        agentBudget: BUDGET,
        entryPoint: entryPoint07Address,
        cUSDCMock: TOKEN,
        vendor: VENDOR,
        admin: owner.address,
        settings: {
          decimals: 6,
          perTxCap: String(PER_TX_CAP),
          holdThreshold: String(HOLD_THRESHOLD),
          holdSeconds: HOLD,
          paysPerDay: Number(PAYS_PER_DAY),
          maxFeePerGas: String(MAX_FEE),
          funded: String(FUND),
        },
        transactions: {},
      };

async function once(name: string, run: () => Promise<TransactionReceipt>) {
  if (evidence.transactions[name]) return;
  const receipt = await run();
  if (name === 'openAccount') evidence.accountId = String(eventArgs(receipt, 'AccountOpened')!.id);
  evidence.transactions[name] = receipt.transactionHash;
  writeFileSync(FILE, JSON.stringify(evidence, null, 2) + '\n');
}
const onDesk = (functionName: string, args: readonly unknown[]): Call => ({
  address: desk.address,
  abi: desk.abi,
  functionName,
  args,
});
const asDesk = (call: Call) =>
  send(owner, onDesk('execute', [call.address, encodeFunctionData(call as Parameters<typeof encodeFunctionData>[0])]));
// For the contract that takes the value the sender is the desk, not the owner.
const encryptAsDesk = (contract: Address, value: bigint) =>
  encrypt({ ...owner, address: desk.address }, contract, value);

await once('openAccount', () => asDesk(budget('openAccount', [desk.address, owner.address])));
const id = BigInt(evidence.accountId!);
await once('setVendor', () => asDesk(budget('setVendor', [id, VENDOR, true])));
await once('setPerTxCap', async () =>
  asDesk(budget('setPerTxCap', [id, ...(await encryptAsDesk(BUDGET, PER_TX_CAP))])),
);
// No window: the guests share the account, and the first ones of a day would use up what may pass at once.
await once('setHoldPolicy', async () =>
  asDesk(budget('setHoldPolicy', [id, ...(await encryptAsDesk(BUDGET, HOLD_THRESHOLD)), HOLD, 0])),
);
await once('mint', () =>
  send(owner, {
    address: USDC,
    abi: parseAbi(['function mint(address to, uint256 amount)']),
    functionName: 'mint',
    args: [owner.address, FUND],
  }),
);
await once('approve', () => send(owner, approveContract(USDC, TOKEN, FUND)));
await once('wrap', () => send(owner, wrapContract(TOKEN, desk.address, FUND)));
await once('fund', async () =>
  asDesk(
    confidentialTransferAndCallContract(
      TOKEN,
      BUDGET,
      ...(await encryptAsDesk(TOKEN, FUND)),
      encodeAbiParameters([{ type: 'uint256' }], [id]),
    ),
  ),
);
await once('deposit', async () => {
  const hash = await owner.wallet.writeContract({
    address: entryPoint07Address,
    abi: entryPoint07Abi,
    functionName: 'depositTo',
    args: [desk.address],
    value: DEPOSIT,
    gasPrice: MAX_FEE,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`depositTo reverted: ${hash}`);
  return receipt;
});
await once('configure', () => send(owner, onDesk('configure', [id, VENDOR, PAYS_PER_DAY, MAX_FEE])));

const deposit = await publicClient.readContract({
  address: entryPoint07Address,
  abi: entryPoint07Abi,
  functionName: 'balanceOf',
  args: [desk.address],
});
console.log(`GuestDesk ${desk.address}, account ${String(id)}, deposit ${String(deposit)} wei: ready`);
process.exit(0); // the SDK workers keep the process alive
