// Gives any AI agent that speaks MCP (Claude, Codex, Gemini and others) a wallet it cannot empty: pay a bill, see what
// became of it, release what is due. The limits, the hold and the veto are in the contract, out of the agent's reach.
// Started by the AI app, not by hand: node scripts/mcp.ts <accountId>
// Keys as in agent-pay.ts: the agent's alone. It stops if the owner's key is there too.
// Unlike agent-ai.ts nobody checks the bill against a list of orders here: the agent decides. That is what the limits and
// the veto are for.
// Pattern: ts.sdk.modelcontextprotocol.io/v2/servers/tools.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { NotEntitledError } from '@zama-fhe/sdk';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { BaseError, formatUnits, getAddress, isAddress, keccak256, parseUnits, stringToHex, type Hex } from 'viem';
import { z } from 'zod';

import { Bills, printable, submittedMemos } from './ai-approver.ts';
import {
  agentAlone,
  ASK_OWNER,
  BUDGET,
  payBill,
  publicClient,
  readPayments,
  releaseDue,
  sentFolder,
  STATUS,
  read,
  withoutRpc,
  type Party,
} from './agent-pay.ts';
import { checkVendors, payOnce, unsettled } from './pay-guard.ts';

const DECIMALS = 6; // cUSDC
const say = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });
const running = new Set<Promise<unknown>>();
// The folder of the project first: it is usually inside the other one. Any way to write the slashes.
const FOLDERS = [join(import.meta.dirname, '..'), homedir()].map(
  (path) => new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\|\//g, '[\\\\/]+'), 'gi'),
);
/** An error goes to the model, and to the company that runs it, as text. It must not carry the address of the node, which
 *  can hold a key, the signed transaction or the folders of this computer. The whole message is in stderr. */
const forModel = (e: unknown) => {
  const { cause, message } = e as Error;
  const viem = [e, cause].find((x) => x instanceof BaseError);
  // viem quotes the whole request after the reason.
  const reason = viem ? `${viem.shortMessage} ${viem.details}` : '';
  const text = viem ? message.replace(viem.message, () => reason) : message;
  return FOLDERS.reduce((rest, folder) => rest.replace(folder, '[folder]'), printable(withoutRpc(text))).slice(0, 600);
};
const orError = (run: () => Promise<ReturnType<typeof say>>) => {
  const answer = run().catch((e: unknown) => {
    console.error(printable(withoutRpc((e as Error).message)));
    return say(`${forModel(e)} Tell the owner. Do not change files yourself.`, true);
  });
  running.add(answer);
  return answer.finally(() => running.delete(answer));
};

/** The memo of a bill. Made here, not by the model: one model writes "hc-2026-1187", the next one "helio-1187", and the
 *  same bill would be paid twice. Letters and digits of the invoice number, then a hash with the vendor. */
const plain = (invoice: string) =>
  invoice
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
export const billId = (invoice: string, recipient: string) =>
  `${plain(invoice)
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 23)}-${keccak256(stringToHex(`${recipient.toLowerCase()} ${plain(invoice)}`)).slice(2, 10)}`;

const Bill = z.object({
  invoice_number: z
    .string()
    .max(100)
    .refine((value) => plain(value) !== '', 'no letter or digit')
    .describe(
      'Only the number, exactly as printed on the bill, for example "HC-2026-1187". Public on chain. The same number ' +
        'and recipient are never paid twice. If the bill has no number, do not make one up: ask the owner.',
    ),
  recipient: z
    .string()
    .refine((value) => isAddress(value, { strict: false }), 'not an address')
    .describe('0x address of the vendor'),
});

type Payments = Awaited<ReturnType<typeof readPayments>>;
const findPayment = (payments: Payments, memo: string) =>
  payments.find((p) => submittedMemos([{ memo }], [p[3]]).length > 0);

export function paymentServer(agent: Party, id: bigint) {
  const server = new McpServer({ name: 'nopeek', version: '0.0.0' });
  server.registerTool(
    'pay_bill',
    {
      description:
        'Pays one bill in confidential USDC on BSC testnet. The amount is encrypted: only you, the owner of the money, ' +
        'an auditor and the recipient can read it. The owner has set limits you cannot see. A payment above them moves ' +
        'nothing, and a large one waits so that the owner can veto it. If a payment moves nothing, do not try a smaller ' +
        'amount, do not split it and do not change the invoice number: tell the owner.',
      inputSchema: Bill.extend({
        amount: z
          .string()
          .regex(/^\d{1,12}(\.\d{1,6})?$/)
          .describe('USDC, for example "12.50"'),
      }),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    ({ invoice_number, recipient, amount }) =>
      orError(async () => {
        const memo = billId(invoice_number, recipient);
        const bill = { memo, vendor: getAddress(recipient), amount: String(parseUnits(amount, DECIMALS)) };
        Bills.parse([bill]);
        const [payments, dir] = [await readPayments(id), sentFolder(id)];
        if (findPayment(payments, memo))
          return say(
            `${invoice_number} of this vendor is already on chain, it is not sent again. Ask payment_status what became ` +
              'of it, and compare the amount: if it is not the amount of this bill, tell the owner.',
            true,
          );
        const onChain = payments.map((p) => p[3]);
        if (unsettled(dir, onChain).includes(memo))
          return say(
            `${invoice_number} was signed before and may still arrive, it is not sent again. Tell the owner.`,
            true,
          );
        const { refused } = await checkVendors([bill], (vendor) => read('isVendor', [id, vendor]));
        if (refused[0]) return say(`Not paid: ${refused[0].problem}`, true);
        const { index, receipt } = await payOnce(
          dir,
          bill,
          async () => (await readPayments(id, payments.length)).map((p) => p[3]), // what came since: the wallet is locked
          (beforeSend) => payBill(agent, id, bill, beforeSend),
        );
        return say(
          `Sent as payment ${String(index)}, transaction ${receipt.transactionHash}. You cannot see yet what became of it: ` +
            'it can have reached the vendor, it can wait so that the owner can veto it, or it moved nothing because of a ' +
            'limit. Ask payment_status.',
        );
      }),
  );

  server.registerTool(
    'payment_status',
    {
      description: 'What became of a bill you paid: pending, released or vetoed by the owner, and the accepted amount.',
      inputSchema: Bill,
      annotations: { readOnlyHint: true },
    },
    ({ invoice_number, recipient }) =>
      orError(async () => {
        const memo = billId(invoice_number, recipient);
        const payments = await readPayments(id);
        const found = findPayment(payments, memo);
        if (!found) {
          const signed = unsettled(
            sentFolder(id),
            payments.map((p) => p[3]),
          ).includes(memo);
          return signed
            ? say(
                `${invoice_number} was signed and may still arrive. Do not pay it under any other invoice number. Tell the owner.`,
                true,
              )
            : say(`There is no payment for ${invoice_number} to ${recipient} on chain.`);
        }
        const [vendor, , handle, , , releaseAt, status] = found;
        // Once, not again and again as in agent-pay.ts: the model waits for this answer.
        let barred = false;
        const accepted = await agent.sdk.decryption
          .decryptValues([{ encryptedValue: handle, contractAddress: BUDGET }])
          .then((clear) => (clear as Record<Hex, bigint>)[handle])
          .catch((e: unknown) => {
            barred = e instanceof NotEntitledError;
            return undefined;
          });
        if (accepted === 0n)
          return say(
            `${invoice_number} to ${vendor}: Nothing was paid. The reason can be a limit, the balance or a lock by the owner, you ` +
              'cannot tell which. Do not try a smaller amount, do not split it and do not use another invoice number. Tell the owner.',
          );
        const amount =
          accepted === undefined
            ? 'The accepted amount cannot be read yet: it may be nothing. ' +
              (barred
                ? 'Try once more. If it stays like this, another agent key paid it: ask the owner.'
                : 'Ask again later.')
            : `Accepted: ${formatUnits(accepted, DECIMALS)} USDC.`;
        const until = new Date(Math.min(Number(releaseAt) * 1000, 8.64e15)).toISOString();
        const became = {
          none: accepted === undefined ? 'If it was accepted, it was paid at once.' : 'It was paid at once.',
          pending:
            `Either it has reached the vendor and cannot be stopped, or it waits. What waits can be released from ${until}, ` +
            'and until somebody does, the owner can veto it. You cannot tell which, also not from the amount: the threshold ' +
            'of the owner can count all payments of a day together. Only the owner sees it.',
          released: 'The contract has sent on what was waiting. Only the vendor can tell that it arrived.',
          vetoed: `The owner vetoed it. ${ASK_OWNER} In any case, do not pay it again yourself.`,
        }[STATUS[status]!];
        return say(`${invoice_number} to ${vendor}: ${STATUS[status]!}. ${amount} ${became}`);
      }),
  );

  server.registerTool(
    'release_due',
    {
      description: 'Sends out every payment whose hold time is over and that the owner has not vetoed.',
      annotations: { idempotentHint: true },
    },
    () =>
      orError(async () => {
        const releases = await releaseDue(agent, id, 0n, false);
        const done = releases.flatMap((r) => r.indexes);
        const { timestamp } = await publicClient.getBlock();
        const left = (await readPayments(id)).flatMap((p, i) =>
          STATUS[p[6]] === 'pending' && p[5] <= timestamp && !done.includes(BigInt(i)) ? [i] : [],
        );
        const text = done.length > 0 ? `Released: ${done.join(', ')}.` : 'Nothing was released.';
        if (left.length > 0)
          return say(`${text} Not released, or not confirmed yet: ${left.join(', ')}. Tell the owner.`, true);
        return say(done.length > 0 ? text : 'Released: nothing is due.');
      }),
  );
  return server;
}

if (import.meta.main) {
  // The AI app can be gone at any time. A failed line of text must not stop a payment that is being sent.
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => undefined);
  // stdout belongs to the protocol. Libraries and their workers write to it too: they get stderr.
  const write = process.stdout.write.bind(process.stdout);
  const out = new Writable({ write: (chunk: Buffer, _encoding, done) => void write(chunk, done) });
  process.stdout.write = process.stderr.write.bind(process.stderr);
  const [id, ...rest] = process.argv.slice(2);
  if (!/^\d+$/.test(id ?? '') || rest.length > 0) throw new Error('Usage: node scripts/mcp.ts <accountId>');
  const agent = await agentAlone(BigInt(id!));
  serveStdio(() => paymentServer(agent, BigInt(id!)), { transport: new StdioServerTransport(process.stdin, out) });
  // The AI app is gone: finish the payment that is being sent, then stop. The SDK workers would keep this alive.
  process.stdin.once('end', () => void Promise.allSettled(running).then(() => agent.sdk.terminate()));
}
