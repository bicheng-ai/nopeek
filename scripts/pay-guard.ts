// Guards between an approved bill and the money: one bill is sent once, and nothing is sent if one recipient would be
// refused. The contract does not check for repeated memos, so this is the last check. No chain connection of its own.
// Before a bill is sent, a file named after its memo is created and never removed. A file whose memo is not on chain
// means the payment may still arrive: a person has to look before that bill can be sent again.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { submittedMemos, type InboxBill } from './ai-approver.ts';

const VETOED = 3; // AgentBudget.HoldStatus

const sentFile = (dir: string, memo: string) => join(dir, `${memo}.json`);

/** Stops if one of the bills was sent by an earlier or a parallel run and its memo is not among `onChain`. */
export function stopIfUnconfirmed(dir: string, bills: InboxBill[], onChain: readonly string[]) {
  const done = submittedMemos(bills, onChain);
  for (const { memo } of bills)
    if (!done.includes(memo) && existsSync(sentFile(dir, memo)))
      throw new Error(
        `${memo} may have been sent already but is not on chain yet: nothing is paid. Look at the agent wallet's ` +
          `transactions in the explorer. Only if none is pending and this bill is not there, delete ${sentFile(dir, memo)}`,
      );
}

/** Stops if a recipient is not on the account's allowlist: pay() would revert in the middle of the list. */
export async function stopIfNotVendor(bills: InboxBill[], isVendor: (vendor: InboxBill['vendor']) => Promise<unknown>) {
  for (const { memo, vendor } of bills)
    if (!(await isVendor(vendor))) throw new Error(`${memo}: ${vendor} is not an allowed vendor, nothing is paid`);
}

/** Runs `pay` for this bill unless its memo is on chain by now or any run on this computer has already sent it. */
export async function payOnce<T>(
  dir: string,
  bill: InboxBill,
  readOnChain: () => Promise<readonly string[]>,
  pay: () => Promise<T>,
) {
  if (submittedMemos([bill], await readOnChain()).length > 0)
    throw new Error(`${bill.memo} is already on chain: another run paid it, stopping`);
  mkdirSync(dir, { recursive: true });
  // 'wx' fails when the file exists, so only one of two parallel runs gets past this line.
  writeFileSync(sentFile(dir, bill.memo), JSON.stringify({ sendingSince: new Date().toISOString() }) + '\n', {
    flag: 'wx',
  });
  return pay();
}

/** False when the owner has to look at a recorded payment: it was over a limit (moved 0), or it was vetoed. A veto takes
 *  back only a held amount, a smaller one had already reached the vendor, and the agent cannot see which it was. */
export const looksPaid = (accepted: bigint, status: number) => accepted > 0n && status !== VETOED;
