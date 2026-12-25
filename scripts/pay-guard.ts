// Guards between an approved bill and the money: one bill is sent once, by one program at a time, and only to a
// recipient the contract accepts. The contract does not check for repeated memos, so this is the last check. No chain
// connection of its own.
// Before a bill is sent, a file named after its memo is created and never removed. A file whose memo is not on chain
// means the payment may still arrive: a person has to look before that bill can be sent again.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { Ref, submittedMemos, type InboxBill, type Refused } from './ai-approver.ts';

type Payable = Pick<InboxBill, 'memo' | 'vendor'>;
/** Called with the signed transaction right before it is sent. */
export type BeforeSend = (signed: { tx: string; nonce: number }) => Promise<void>;

/** Reads a list. Some Windows editors put an invisible mark in front, which JSON does not allow. */
export const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));

export const sentFile = (dir: string, memo: string) => join(dir, `${memo}.json`);

/** The memos of all notes in the folder that are not among `onChain`, also of bills that are on no list any more: an
 *  earlier or a parallel run signed them, and they can still arrive. */
export function unsettled(dir: string, onChain: readonly string[]) {
  const memos = existsSync(dir) ? readdirSync(dir).map((name) => name.replace(/\.json$/, '')) : [];
  const notes = memos.filter((memo) => Ref.safeParse(memo).success).map((memo) => ({ memo }));
  const done = submittedMemos(notes, onChain);
  return notes.map((note) => note.memo).filter((memo) => !done.includes(memo));
}

/** Sets the bills apart whose recipient is not on the account's allowlist: pay() would revert for them. */
export async function checkVendors<B extends Payable>(
  bills: B[],
  isVendor: (vendor: InboxBill['vendor']) => Promise<unknown>,
) {
  const allowed: B[] = [];
  const refused: Refused[] = [];
  for (const bill of bills)
    if (await isVendor(bill.vendor)) allowed.push(bill);
    else refused.push({ memo: bill.memo, problem: `${bill.vendor} is not an allowed vendor` });
  return { allowed, refused };
}

const LOCK_MAX = 120_000; // ms: far longer than it takes to ask for a nonce, sign and send

/** Runs `fn` while no other program on this computer runs one with the same `lock` file. A program that is cut off
 *  leaves the file behind. It is not removed here: only a person can tell that nothing is running any more. */
export async function oneAtATime<T>(lock: string, fn: () => Promise<T>) {
  mkdirSync(dirname(lock), { recursive: true });
  for (;;) {
    try {
      writeFileSync(lock, `process ${String(process.pid)}\n`, { flag: 'wx' });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
      // Also a time in the future: the clock was set back since, and the wait would last until it is there again.
      if (Math.abs(Date.now() - since) > LOCK_MAX)
        throw new Error(
          `${lock} is there since ${new Date(since).toISOString()}: this transaction is not sent. A payment program ` +
            `was probably cut off while it was sending. Make sure that none is running on this computer, then delete ` +
            `that one file and run again: the next run says which bill needs a look. Do not delete the other files there.`,
        );
      await sleep(500);
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** Runs `pay` for this bill. `pay` must await the function it is given right before it sends: that one stops if the memo is
 *  on chain by now or any run on this computer has already sent it. What fails earlier leaves no note. What fails later
 *  proves nothing: the reply can be lost, and a node can be wrong about a payment that is still on its way. */
export async function payOnce<T>(
  dir: string,
  bill: Payable,
  readOnChain: () => Promise<readonly string[]>,
  pay: (beforeSend: BeforeSend) => Promise<T>,
) {
  let noted = false;
  const paid = pay(async (signed) => {
    if (submittedMemos([bill], await readOnChain()).length > 0)
      throw new Error(`${bill.memo} is already on chain: another run sent it, stopping`);
    mkdirSync(dir, { recursive: true });
    // 'wx' fails when the file exists, so only one of two parallel runs gets past this line.
    const note = { sendingSince: new Date().toISOString(), ...signed };
    try {
      writeFileSync(sentFile(dir, bill.memo), JSON.stringify(note) + '\n', { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      throw new Error(`${bill.memo} was signed by another run and may still arrive: do not pay it under a new id`, {
        cause: e,
      });
    }
    noted = true;
  });
  try {
    return await paid;
  } catch (e) {
    if (!noted) throw e;
    throw new Error(
      `${bill.memo} was signed and may still arrive, whatever the node says: do not pay it under a new id. ` +
        (e as Error).message,
      { cause: e },
    );
  }
}
