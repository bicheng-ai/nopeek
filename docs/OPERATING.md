# Operating NoPeek

[简体中文](OPERATING.zh-CN.md)

## Run the agent program

Start with [the steps in the README](../README.md#run-the-agent-program). These are the details.

- The program reads the address and the interface of the contract from `ignition/deployments/chain-97`. This repository has them for our contract. `npm run clean` deletes them, and `git restore ignition` brings them back. **If you deployed a contract of your own, copy that folder** from the computer that deployed, with its `artifacts`. It holds no key. Do not deploy on the agent's computer, and never bring the owner's key. In a copy with your own contract, `test/deployment.ts` fails: it compares the record with our website.
- A bill list names its contract and account, as [`scripts/bills.json`](../scripts/bills.json) does: `{ "contract": …, "accountId": …, "bills": […] }`. A list for another contract or account, or one that names none, is not paid.
- It checks the whole list before the first payment. A bad amount or address, or the same memo twice, stops it with nothing paid. Memos may use lower-case letters, digits, `_` and `-`, up to 32 characters.
- If one vendor in the list is not on the allowlist, nothing is paid or released.
- Payments that are due from earlier runs are released first. If a new payment then fails, for example because the token blocks that vendor, the run stops there and later bills are not paid. The next run releases what was just paid. Take the failed bill out before you run again; the ones already paid are skipped.
- The list is read once, at the start. Changing it during a run has no effect. To stop a run, pause the account in the contract or close the program.
- **Do not delete `evidence/ai-sent/`.** The program notes there what it sends, with the transaction hash and nonce. A noted bill that is not on chain is not sent again: the run warns, pays the other bills and ends with exit code 1. That payment can still arrive, even if the explorer shows nothing, so do not pay it under a new memo: both could be paid. The warning says when the note may be deleted.
- Use one agent key in one folder only. A second copy of the folder does not know what the first one just sent and can pay the same bill again. If you move, take `evidence/ai-sent/` with you.
- Two programs in the same folder take turns through a file `evidence/ai-sent/<wallet>.lock`. A crash can leave it behind, and then nothing is sent. Make sure that no payment program is running, then delete only that file.
- The program believes the one node you give it. A lying node can hide payments, say that a bill was paid, or make a paid bill look like 0. If something looks odd, check with another node.
- **Refused (accepted 0):** nothing was paid. Before you bill it again under a new memo, check the payment with another node or ask the owner.
- **Vetoed (accepted more than 0):** the vendor may have the money already, because a veto takes back only a held amount. Ask the owner to decrypt the held amount of that payment. If it is 0, the vendor was paid: do not pay again. If it is not 0, the money came back.
- "Released" means that the contract sent the money on. Only the vendor can tell that it arrived.
- If you give the agent a new key, the program cannot read the amounts the old key paid. It says so and still pays the new bills. Ask the owner what those old payments moved before you take them off the list: it may be nothing. An old agent can use up the memos of future bills with payments of 0. Give such bills new memos.
- Exit code 1 means someone should look: a bill was refused, vetoed or cannot be read, in this run or an earlier one; the accepted amount is not the amount of the bill; a signed bill is not on chain; a payment is still held or could not be released; or the program failed.

## Run the AI approver

The AI approver (`node scripts/agent-ai.ts <accountId>`) adds a step before paying. It needs `ANTHROPIC_API_KEY` in a file named `ai.env`:

- It reads your `purchases.json` and `inbox.json` from `private/` and stops without that folder. `--sample` takes the public lists in `scripts/` instead. Those name an account on our first contract, so with the current contract it stops and pays nothing. `--decide-only` asks the model and pays nothing; without `private/` it uses the public lists.
- The program matches each bill to a purchase in `purchases.json`: the item text, the vendor and the amount must be exactly the ones in it. The model then reads each bill that is left, one at a time, and can only say no, for example because the note says the order was cancelled. So a model that has been fooled can only pay for what you ordered, at the price you agreed.
- A bill that is not paid stops only itself. The program lists it as NOT PAID with the reason, ends with exit code 1, and still pays the others. A second bill for a purchase that is already paid is only mentioned.
- Nothing here checks that the goods arrived: list a purchase only when it may be paid.
- The purchase list names its contract and account. The program stops if you run it for another one, because the list would be paid twice.
- Each purchase has its own id, which goes on chain as the **public** memo. A purchase is paid once, even if it is billed again under another number. To pay a refused or vetoed purchase again, first do the check above. Then give it a new id and take the old one off the list.
- Two purchases with the same item, vendor and amount are not accepted, because an old bill could then be paid from the second one. Write the month or an order number into the item.
- Take bills that were turned down out of the inbox. Otherwise the model is asked again, and charged for, on every run. Once three bills for one purchase were turned down or got no answer, the rest are not sent to the model. Server errors do not count, but no more than 10 are ever sent. A call without an answer is given up after 120 seconds and tried up to 3 times.
- Bills and purchases go in clear to the model provider (Anthropic). A full run also writes them to an `evidence/ai-run-….json` file, which git ignores. Bills that fit no purchase are not sent to the provider.

## Moving to a new contract

A new contract does not know the old payments, so an old list would be paid again in full.

1. Stop the payment program. On the old account, release or veto every waiting payment: anyone could still release it later.
2. Pause the old account and take the money back.
3. Keep a copy of `ignition/deployments/chain-97`, then deploy with `npm run deploy:bscTestnet -- --reset`. On the computer that deployed, without `--reset` it says "Nothing new to deploy" and keeps the old address. A fresh copy deploys a new contract either way.
4. Write a new list that names the new contract and account and holds only unpaid bills.
