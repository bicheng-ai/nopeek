# Architecture

NoPeek lets an owner give an AI agent an encrypted budget, limit what it can spend, and stop a large payment before the vendor gets it.

This page explains how the parts fit together. For who can see what, read [PRIVACY.md](PRIVACY.md). The source of truth is [`contracts/AgentBudget.sol`](../contracts/AgentBudget.sol).

## The parts

| Part                                 | What it does                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `AgentBudget` contract               | Keeps the accounts, checks the limits, holds large payments, decides who may decrypt what        |
| Encrypted token (ERC-7984)           | Holds and moves the money. On testnet this is Zama's cUSDCMock. The token is fixed at deployment |
| Zama Protocol                        | Computes on encrypted numbers and decrypts only for addresses on a value's access list           |
| Agent program `scripts/agent-pay.ts` | Pays a list of bills, checks what was really accepted, waits, then releases                      |

Encrypted numbers appear on chain as **handles**: 32-byte references to a ciphertext. A handle tells a reader nothing about the number.

One contract serves many accounts. All their money sits together in the contract's token balance, and each account has its own encrypted balance. One owner can have several agents, one account each.

## Roles

| Role    | Can do                                                                                                                       |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Owner   | Fund, take money back, set limits, manage the vendor list, veto, pause, replace the agent or auditor, share with the auditor |
| Agent   | Pay vendors on the list. It cannot change settings, veto or take money back                                                  |
| Vendor  | Receive money                                                                                                                |
| Auditor | Read what the owner shares, nothing else                                                                                     |
| Anyone  | Release a payment once its waiting time is over                                                                              |

## Payment flow

```mermaid
flowchart TD
    A["Agent calls pay with an encrypted amount"] --> B{"Caller is the agent,<br/>account not paused,<br/>vendor on the list?"}
    B -->|No| X["Transaction fails"]
    B -->|Yes| C["Compare with balance, per-payment cap and period cap<br/>(encrypted)"]
    C -.->|Over any of them| D["Amount becomes 0"]
    C -.->|Within all of them| K["Amount stays as asked"]
    D --> Q{"Hold policy set?<br/>(public)"}
    K --> Q
    Q -->|No| F["Amount goes to the vendor at once<br/>(0 if it was refused)"]
    Q -->|Yes| E["Compare with hold threshold<br/>(encrypted)"]
    E -.->|At or under| F
    E -.->|Above| G["Full amount waits in the contract"]
    F --> H["Transaction succeeds and a payment is recorded"]
    G --> H
    H -->|A hold policy is set| P["Status: Pending"]
    P -->|Owner vetoes before release| V["Vetoed: held part returns to the budget"]
    P -->|Waiting time over, anyone releases| R["Released: held part goes to the vendor"]
```

Dotted lines are encrypted outcomes. Someone watching the chain sees the same steps for all of them. Whether a hold policy is set is public, so that branch is a solid line.

Before this, the owner sets up the account:

1. `openAccount(agent, auditor)`. The caller becomes the owner.
2. `setVendor(id, vendor, true)` for each vendor.
3. Convert ordinary USDC into the encrypted token with the token's own `wrap`. **This amount is public.**
4. Fund the account with the token's `confidentialTransferAndCall`. The amount is encrypted. The contract accepts funding only from its own token and only from the account's owner, and credits what actually arrived.
5. Set any of the three limits. A limit that was never set is not checked.

A plain token transfer to the contract is not credited to any account and cannot be recovered.

## The three limits

| Limit           | Function        | When a payment is over it                        |
| --------------- | --------------- | ------------------------------------------------ |
| Per-payment cap | `setPerTxCap`   | 0 is moved                                       |
| Period cap      | `setPeriodCap`  | 0 is moved                                       |
| Hold threshold  | `setHoldPolicy` | The full amount waits, and the owner can veto it |

The balance is checked too: asking for more than is left moves 0.

**Why 0 instead of an error.** If the transaction failed, anyone could learn from the failure that the amount was over a limit. So it succeeds, a payment is recorded, and the amount is an encrypted 0. The agent has to decrypt its own payment record to know whether money moved.

**Period cap.** It stops the agent from splitting one large amount into many small ones.

- Periods follow the clock: period number = block time ÷ period length. The length is public.
- An agent can spend a full cap just before a period ends and another just after.
- Changing only the cap keeps the count for the current period. Changing the length restarts it.
- The contract compares the amount with what is left, `cap − min(cap, spent)`. If the owner lowers the cap below what is already spent, what is left is 0.

**Order.** Balance and caps come first. A payment over a cap is never held; it is simply 0.

The caps and the hold threshold can be changed but not removed. Setting a very large number has the same effect.

## Hold and veto

With a hold policy, **every** payment is recorded as `Pending`, including those already paid in full and those that moved 0. Marking only the held ones would show everyone which they were.

- The amount leaves the budget at payment time, whether it is paid or held. It also counts as spent, and against the period cap.
- **Release.** After the waiting time, anyone can call `release`, or `releaseMany` for up to 8 payments. A vendor therefore does not depend on the owner or the agent. Nobody has to say yes to a payment: if the owner does nothing, it can go out.
- **Veto.** Only the owner, and only before release. This works after the waiting time and while the account is paused. The held part returns to the balance and comes off the spent total. The period allowance is **not** given back.
- **Pause.** Stops payments and releases. Veto and taking money back still work.
- **Waiting time.** Public, and it cannot be 0. It is the time the owner has to react, so a very short one gives little protection.

`releaseMany` fails as a whole if any payment in it can no longer be released, for example because someone released it first. The agent program then reads the state again and retries.

The agent program releases **everything** that is due, not only the payments that were really held. Choosing would reveal which ones those were.

**If the agent's key is stolen**, use this order: pause, veto suspicious pending payments one by one, replace the agent, unpause. Replacing the agent or removing the vendor does not cancel payments that are already waiting.

## Who is given access

Every encrypted number has its own access list. The contract adds addresses when it creates the number.

| Encrypted number                       | Contract | Owner | Agent                 | Vendor    | Auditor                      |
| -------------------------------------- | -------- | ----- | --------------------- | --------- | ---------------------------- |
| Balance, total spent                   | Yes      | Yes   | Current agent         | No        | Only with `shareTotals`      |
| Spent this period                      | Yes      | Yes   | Current agent         | No        | No                           |
| Per-payment cap, period cap, threshold | Yes      | Yes   | No                    | No        | No                           |
| Accepted amount of a payment           | Yes      | Yes   | Agent at payment time | See below | Only with `shareWithAuditor` |
| Held part of a payment                 | Yes      | Yes   | No                    | No        | No                           |

- **The vendor's access comes from the token.** It can read each transfer it receives. Without a hold policy, that is the same number as the accepted amount.
- **The held part is not given to the agent.** If it were, one payment would tell the agent which side of the threshold it was on.
- **Every change makes a new number with a new access list.** A shared snapshot therefore stays at that moment, and a replaced agent cannot read later values.
- **Access can never be removed.** See [PRIVACY.md](PRIVACY.md).

`shareWithAuditor` opens the accepted amount of chosen payments. `shareTotals` opens the balance and total spent as they are at that moment.

## Accounting rules

- Every balance change uses the amount the token says it moved, not the amount requested. **Release is the exception:** it does not check. That is fine with a standard token, and not with one whose issuer can freeze balances.
- Balance + total spent = what the owner put in minus what the owner took back. Held money counts as spent.
- The total spent stops at the largest 64-bit number instead of wrapping around to a small one.
- Functions that call the token are protected against reentrancy.

## Cost

The Zama Protocol limits encrypted work per transaction, measured in HCU: 20,000,000 in total and 5,000,000 in depth. Total HCU and depth were measured on the local chain with our own test token, including that token's work. HCU was not measured on testnet, where the token is Zama's cUSDCMock. The gas column is from testnet.

| Action                           | Total HCU | Depth     | Gas on BSC testnet |
| -------------------------------- | --------- | --------- | ------------------ |
| Fund                             | 1,551,160 | 738,000   | 1,111,360          |
| Pay, all three limits set        | 2,740,160 | 1,552,000 | about 1,469,000    |
| Release one payment              | 586,032   | 369,000   | 407,791            |
| Release 8 payments (the maximum) | 4,688,256 | 1,888,000 | 2,535,593          |
| Veto                             | 324,000   | 162,000   | 295,620            |
| Take money back                  | 952,064   | 573,000   | 763,683            |

The payment figure leaves out two special cases that cost more: a vendor's first payment (1,511,330) and the first payment of a new period (1,564,284). Testnet gas comes from one run; see [evidence/bsc-testnet.json](../evidence/bsc-testnet.json).

## Extending it, and what mainnet needs

Accounts are stored by number, and the token is a deployment setting. The contract cannot be upgraded: a new version means a new deployment, and each owner moves their own money. Old payment records and auditor access stay with the old contract.

Before any mainnet use, at least this has to happen:

1. Make release use the amount the token really moved, and measure the cost again.
2. Choose a real ERC-7984 token and run the whole test suite against it.
3. Get an independent review of the contract.
4. Decide how to handle a lost or stolen owner key. There is no way to change the owner today.
