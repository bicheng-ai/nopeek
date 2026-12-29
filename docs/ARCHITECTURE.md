# Architecture

NoPeek lets an owner give an AI agent an encrypted budget, limit what it can spend, and stop a large payment before the vendor gets it.

This page explains how the parts fit together. For who can see what, read [PRIVACY.md](PRIVACY.md). It describes [`contracts/AgentBudget.sol`](../contracts/AgentBudget.sol) as it is in this repository. The website and the [end-to-end run](../README.md#testnet-evidence) use this version on testnet; two [earlier ones](#the-deployed-versions) are still on chain.

## The parts

| Part                                 | What it does                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `AgentBudget` contract               | Keeps the accounts, checks the limits, holds large payments, decides who may decrypt what         |
| Encrypted token (ERC-7984)           | Holds and moves the money. On testnet this is Zama's cUSDCMock. The token is fixed at deployment  |
| Zama Protocol                        | Computes on encrypted numbers and decrypts only for addresses on a value's access list            |
| Agent program `scripts/agent-pay.ts` | Releases what is due, pays a list of bills, checks what was really accepted, waits, then releases |
| Payment tools `scripts/mcp.ts`       | The same payment program as tools that any AI model with MCP support can call                     |
| AI approver `scripts/agent-ai.ts`    | Matches bills to purchases, lets a model stop a bill, then runs the agent program                 |

Encrypted numbers appear on chain as **handles**: 32-byte references to a ciphertext. A handle tells a reader nothing about the number.

One contract serves many accounts. All their money sits together in the contract's token balance, and each account has its own encrypted balance. So if the token issuer acts against one account, it can only act on the whole pool, and other accounts can be hit. One owner can have several agents, one account each.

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
5. Set any of the limits. A limit that was never set is not checked, so set them before you fund the account: until then the agent can spend everything.

A plain token transfer to the contract is not credited to any account and cannot be recovered.

## The limits

| Limit           | Function        | When a payment is over it                        |
| --------------- | --------------- | ------------------------------------------------ |
| Per-payment cap | `setPerTxCap`   | 0 is moved                                       |
| Period cap      | `setPeriodCap`  | 0 is moved                                       |
| Hold threshold  | `setHoldPolicy` | The full amount waits, and the owner can veto it |

One more guard counts instead of comparing amounts: the [refusal limit](#the-refusal-limit), `setRefusalLimit`.

The balance is checked too: asking for more than is left moves 0.

**Why 0 instead of an error.** If the transaction failed, anyone could learn from the failure that the amount was over a limit. So it succeeds, a payment is recorded, and the amount is an encrypted 0. The agent has to decrypt its own payment record to know whether money moved.

**Period cap.** It stops the agent from splitting one large amount into many small ones.

- Periods follow the clock: period number = block time ÷ period length. The length is public.
- An agent can spend a full cap just before a period ends and another just after.
- Changing only the cap keeps the count for the current period. Changing the length restarts it.
- The contract compares the amount with what is left, `cap − min(cap, spent)`. If the owner lowers the cap below what is already spent, what is left is 0.

**The hold threshold can count for a whole day.** `setHoldPolicy` takes a window in seconds. With 0, each payment is compared with the threshold on its own, and a thief who cuts a large amount into small ones never sets it off. With a window of 86,400, the threshold is what may leave **in one day** without waiting, all payments together.

- A payment that no longer fits waits as a whole. A smaller one after it can still go out at once.
- Payments that are refused or held use nothing of the allowance. A veto does not change it.
- Windows follow the clock, like periods, so up to twice the threshold can go out around a boundary.
- Every call of `setHoldPolicy` starts the count again. The length of the window is public, the threshold and the count are not.

**Why the threshold is a secret.** A stolen agent key can pay only the vendors on the owner's list, so the thief works with one of them, for example through false bills. On a chain where rules are public, the thief reads the threshold, stays under it, and nobody is told. Here the thief has to guess, and the first wrong guess is a held payment that the owner can see. Tested locally with a threshold of 500 a day: a thief who knows it took 2,500 in five days and nothing was held. One who doubles the amount each time got 255 and was held on the first day, at the ninth payment. Another way of guessing gives other numbers.

**Order.** Balance and caps come first. A payment over a cap is never held; it is simply 0.

The caps and the hold threshold can be changed but not removed. Setting a very large number has the same effect.

### The refusal limit

Without it, an agent can look for the caps by trying amounts, and a refused try costs only gas. With `setRefusalLimit`, after a certain number of refused payments everything the agent asks for moves 0, small amounts too.

- **The number is encrypted, like the limits.** A thief who can read "3" stops after two tries. Here every guess can be the one that locks the account. The count is encrypted too, and only the owner can read either.
- Nothing on chain shows that an agent is locked out. The agent notices when an amount that used to go through moves 0.
- It stays locked until the owner calls `setRefusalLimit` again. That starts the count at 0. A limit of 0 locks at once, which stops the agent without telling anyone; a very large number has the same effect as no limit.
- An honest mistake counts too, such as a bill over the cap or over the balance. A vendor can send such bills on purpose to an agent that pays every bill. Replacing the agent does not reset the count.
- Payments that are already held still go out when their time is over. Veto them, or pause first.
- It ends a search, it does not prevent one. An agent that climbs from below and really pays gets close to the cap before it is locked out. The period cap and the hold window limit what that costs.

## Hold and veto

With a hold policy, **every** payment is recorded as `Pending`, including those already paid in full and those that moved 0. Marking only the held ones would show everyone which they were.

- The amount leaves the budget at payment time, whether it is paid or held. It also counts as spent, and against the period cap.
- **Release.** After the waiting time, anyone can call `release`, or `releaseMany` for up to 8 payments. A vendor therefore does not depend on the owner or the agent. Nobody has to say yes to a payment: if the owner does nothing, it can go out.
- **Veto.** Only the owner, and only before release. This works after the waiting time and while the account is paused. The held part returns to the balance and comes off the spent total. The period allowance is **not** given back.
- **Pause.** Stops payments and releases. Veto and taking money back still work. A pause does **not** stop the waiting time: look at every waiting payment before you unpause, because anyone may be able to release it at once.
- **Waiting time.** Public, and it cannot be 0. It is the time the owner has to react, so a very short one gives little protection.

`releaseMany` fails as a whole if any payment in it can no longer be released, for example because someone released it first. The agent program then releases that batch one by one. It lists the payments that still cannot be released, for example because the token blocks a vendor, and ends with exit code 1. A blocked vendor does not stop the release of the others.

Paying is different. If a payment fails, the run stops there and later bills are not paid. Payments due from earlier runs have already gone out, because the program releases them first. What was just paid is released by the next run, or by anyone.

The agent program releases **everything** that is due, not only the payments that were really held. Choosing would reveal which ones those were.

**If the agent's key is stolen**, use this order: pause, replace the agent, veto suspicious pending payments one by one, set a new hold threshold, look at every payment that is still waiting, unpause. Then look at the memos the old agent used: a bill whose memo it took with a payment of 0 needs a new memo. Replacing the agent first matters: every veto changes the balance or leaves it as it was, and both tell the current agent which side of the threshold that payment was on. The new agent sees this too, so change the threshold. Replacing the agent or removing the vendor does not cancel payments that are already waiting.

**To take everything back**, pause first. Otherwise the agent can pay one tiny unit just before, and your request is then over the balance and moves 0, although the transaction succeeds. Decrypt the balance afterwards to check.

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
- **The token can use every amount it moves.** Whoever controls the token can therefore read all of them, past ones too: [PRIVACY.md](PRIVACY.md#three-parties-the-table-leaves-out).
- **Access can never be removed.** See [PRIVACY.md](PRIVACY.md).

`shareWithAuditor` opens the accepted amount of chosen payments. `shareTotals` opens the balance and total spent as they are at that moment.

## Accounting rules

- Every balance change uses the amount the token says it moved, not the amount requested. If a release moves less than was held, the rest goes back to the budget and comes off the total spent. The payment is marked `Released` all the same, so that status does not prove that the vendor was paid.
- The contract refuses an amount that the token itself may not read. Otherwise a hostile token could name an account's balance or limit as "the amount that moved", and an accomplice would read it as their own balance. A number the token makes up itself is accepted: **whoever controls the token controls the money**.
- Balance + total spent = what the owner put in minus what the owner took back. Held money counts as spent.
- The total spent stops at the largest 64-bit number instead of wrapping around to a small one, and stays there, also after a veto. After that it means nothing any more. The balance stays right. It takes more than 18 trillion USDC of spending to get there, so only a test token that anyone can mint reaches it.
- Everything that moves money or changes a balance is protected against reentrancy, `veto` included.

## Cost

The Zama Protocol limits encrypted work per transaction, measured in HCU: 20,000,000 in total and 5,000,000 in depth. Total HCU and depth were measured for this source on the local chain with our own test token, including that token's work. The gas column is from the testnet run with the current contract and Zama's cUSDCMock.

| Action                           | Total HCU | Depth     | Gas on BSC testnet |
| -------------------------------- | --------- | --------- | ------------------ |
| Fund                             | 1,551,160 | 738,000   | 1,089,518          |
| Pay, every guard set             | 3,397,226 | 1,577,000 | about 1,723,000    |
| Release one payment              | 1,210,032 | 586,000   | 687,286            |
| Release 8 payments (the maximum) | 9,680,256 | 2,105,000 | 3,458,760          |
| Veto                             | 462,000   | 217,000   | 334,031            |
| Take money back                  | 952,064   | 573,000   | 767,305            |

Another token can cost more. 8 releases went over the depth limit with other test tokens: at most 5 fitted with OpenZeppelin's freezable token and 6 with two that limit how much one holder may have. Releasing one by one still works.

The payment figure is with a hold window and a refusal limit. Without those two, a payment used about 1,477,000, and the first payment of a new period cost more: 1,532,398, or 1,589,290 for the very first payment of the account. With a window, a payment that started both a new window and a new period used 1,699,464, against 1,575,683 for the next one, both without a refusal limit. Testnet gas comes from one run; see [evidence/bsc-testnet-2.json](../evidence/bsc-testnet-2.json).

## The deployed versions

**The current one**, [`0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF`](https://testnet.bscscan.com/address/0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF), was deployed on 25 December 2026 from the source in this repository. The website uses it. Its source has been [verified on Sourcify](https://repo.sourcify.dev/97/0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF) since 29 December 2026, as an exact match.

**The second one**, [`0x25A6916492ad2f91b9B948B7a26De81dFEbF77Eb`](https://testnet.bscscan.com/address/0x25A6916492ad2f91b9B948B7a26De81dFEbF77Eb), was used on 24 and 25 December 2026 for [the test with a real AI](../evidence/fooled-agent.json). It has the four repairs below, but not the hold window and not the refusal limit.

**The first one**, [`0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f`](https://testnet.bscscan.com/address/0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f), carried the end-to-end run in [evidence/bsc-testnet.json](../evidence/bsc-testnet.json). It was compiled from [the source at commit 2cad194](https://github.com/bicheng-ai/nopeek/blob/2cad194/contracts/AgentBudget.sol). Anyone can check this on [Sourcify](https://repo.sourcify.dev/97/0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f), where it has been verified since 24 December 2026. Sourcify says "match", not "exact match", because we compiled with another license line at the top of the file (MIT). That changes a checksum attached to the code, not what the code does.

The first one has neither the hold window nor the refusal limit, and four things are **still true of it**:

- **Release does not check what the token moved.** If the token moves less than asked, the payment is still marked done and the rest is stuck for good.
- **The contract believes any amount the token names.** Someone who can change the token's code and opens an account of their own can read every account's balance, total spent, spent this period and limits, and held amounts before they are released.
- **`veto` is not protected against reentrancy.** This needs a token that calls back during a transfer and an owner that is itself a contract. A veto in the middle of a payment spoils that owner's total spent; in the middle of taking money back, it loses that owner's held money. We saw no such call in the testnet token.
- **After the total spent has reached the 64-bit maximum, a veto lowers it** to a number that means nothing.

## Extending it, and what mainnet needs

Accounts are stored by number, and the token is a deployment setting. The contract cannot be upgraded: a new version means a new deployment, and each owner moves their own money ([steps](OPERATING.md#moving-to-a-new-contract)). Old payment records and auditor access stay with the old contract.

Before any mainnet use, at least this has to happen:

1. Choose a real ERC-7984 token and run the whole test suite against it.
   - Measure how many releases fit in one batch.
   - The amount it reports must be exactly what left the contract, so a token that takes a fee and reports less is out.
   - Whoever controls the token can read the amounts and take the money. Prefer one that cannot be upgraded and has no observers (addresses its owner lets read every transfer), or one where both need several signatures and a delay.
   - We saw no ready-made one on BNB Smart Chain mainnet. [Zama's address list](https://github.com/zama-ai/protocol-registry/blob/main/mainnet.json) (read on 24 December 2026) has the protocol contracts there, but all its encrypted token wrappers are on Ethereum. You may have to deploy a wrapper yourself.
2. Get an independent review of the contract.
3. Decide how to handle a lost or stolen owner key. There is no way to change the owner today.
4. Get access to a mainnet relayer, the service that passes on encryption and decryption requests. Zama's hosted one [needs an API key](https://docs.zama.org/protocol/sdk/guides/authentication) with every request. Keep that key on a server, never in a web page. Zama's page names Ethereum and Polygon, not BNB Smart Chain; that the same holds there is our assumption.
5. Estimate the cost: gas × the current gas price. At 0.05 gwei, the price a public mainnet node gave on 24 December 2026, a payment of 1,723,000 gas would cost about 0.00009 BNB, and a single release about 0.00003 BNB. This uses the testnet gas of the current contract and leaves out what the relayer may charge. We have not measured anything on mainnet.
6. Reach the owner when a payment waits. The [owner page](../web/owner.html) shows waiting payments and sends the veto, but it can only notify while it is open in a browser. A message that arrives when it is closed needs a service that watches the chain.
