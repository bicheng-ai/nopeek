# Privacy

NoPeek hides **amounts and limits**. It does not hide **who pays whom, or when**.

This page lists what each person can see, what stays public, what can be worked out anyway, and what the project cannot do yet. It describes the contract in this repository. The website and the end-to-end run use this version on testnet.

- "Tested locally" means a test in [`test/AgentBudget.ts`](../test/AgentBudget.ts) or [`test/access-rules.ts`](../test/access-rules.ts) on a simulated chain.
- "Tried locally" means a one-off test on the same simulated chain that is not in this repository.
- "Measured on testnet" means the recorded run with this version; its numbers are in the [README](../README.md#testnet-evidence).

## Who can decrypt what

| Data                                                    | Owner                                              | Agent                                                                     | Vendor                                                                                   | Auditor                                                                                  | Everyone else                                    |
| ------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Balance                                                 | Yes                                                | Yes                                                                       | No, but it can narrow it down                                                            | Only a shared snapshot                                                                   | No                                               |
| Total spent                                             | Yes                                                | Yes                                                                       | No, but see [below](#what-can-be-worked-out)                                             | Only a shared snapshot                                                                   | No                                               |
| Spent this period                                       | Yes                                                | Yes                                                                       | No, but a sole vendor can add up what it received (too low after a veto)                 | No, but it can work it out from shared payments, or from snapshots if nothing was vetoed | No                                               |
| Per-payment cap, period cap                             | Yes                                                | No, but it can find them                                                  | No, but it can narrow them down                                                          | No                                                                                       | No                                               |
| Hold threshold                                          | Yes                                                | No, but it can sometimes find it                                          | No, but it can narrow it down                                                            | No, but snapshots around vetoes can narrow it down                                       | No                                               |
| Number of refused payments                              | Yes                                                | No, but it can count its own                                              | No, but it sees when it receives 0                                                       | No, but it can count them if every payment is shared                                     | No                                               |
| Refusal limit                                           | Yes                                                | No, but it notices when it is locked out                                  | No                                                                                       | No                                                                                       | No                                               |
| Sent without waiting in this window                     | Yes                                                | No, unless the vendors tell it what arrived                               | No, but a sole vendor can add up what arrived at once                                    | No                                                                                       | No                                               |
| Accepted amount of a payment (paid now + held)          | Yes                                                | Payments made while it was the agent                                      | Its own, only when no hold policy is set; it can sometimes work out what others received | Shared payments, and what it can work out from snapshots                                 | No                                               |
| Held part of a payment                                  | Yes                                                | No, but a veto shows it                                                   | No, but it sees what arrives and when                                                    | No, but snapshots around a veto can show it                                              | No                                               |
| What the vendor actually receives, transfer by transfer | Yes with no hold policy; otherwise can work it out | Only when no hold policy is set, for payments made while it was the agent | Yes, its own                                                                             | Only when no hold policy is set, for shared payments                                     | No, unless the vendor converts it back each time |
| Amounts the owner puts in or takes back                 | Yes                                                | Can work it out from the balance                                          | No                                                                                       | Can work out the net total from a snapshot                                               | No                                               |

Measured on testnet: everyone without access was refused. The Zama SDK refused them after checking the on-chain access list. **We have not tried** sending requests straight to Zama's decryption service without the SDK.

### Three parties the table leaves out

**Whoever controls the token.** The token has to be able to use every amount it moves: funding, payments, releases, money taken back, and the pool.

- **The owner of the testnet token can let somebody read all of these amounts today, past ones included.** The token has a function for it (`addObserver`). On 24 December 2026 there were no observers (`observerCount` was 0). We checked this by reading the chain and simulating the call; asking the decryption service with such access has not been tried. We do not know who is behind the owner address.
- **Whoever can upgrade the token can do the same.** The testnet token can be upgraded; we have not checked who controls that.
- From these amounts both can work out a balance, apart from money that is still waiting, and narrow down the hold threshold. Neither can open the balance, the limits or a held amount that is not released: the contract refuses any amount that the token itself may not read. Tested locally.
- **Whoever can upgrade the token also controls the money.** A token that reports made-up numbers can hand the whole shared pool to an accomplice. Tested locally. This contract cannot prevent it.

**The AI model provider.** If you use the AI approver, each bill that fits a purchase, and that purchase, go to Anthropic in clear: amounts, vendor addresses, item texts and notes. The balance and the three limits are not sent. A full run also writes the bills and purchases to an `evidence/ai-run-….json` file on your computer. Git ignores these files; look through one before you share it.

The same goes for the payment tools ([`scripts/mcp.ts`](../scripts/mcp.ts)): the company whose model you choose sees the amount, vendor and reference of each bill, and the accepted amounts, in clear.

**Visitors of the website demo.** They share one test account of the [`GuestDesk`](../contracts/GuestDesk.sol) contract, which is both its owner and its agent. A visitor does not get the agent's key: the browser makes a throwaway key, the visitor signs with it, and the desk makes the payment or the veto. Everyone can see the address of a visitor's throwaway key, when it paid and whether it took the payment back. A visitor can read its own amount. The demo vendor reads what arrives. The admin of the desk can give itself the right to read every amount, and a visitor can find out the limits of this account. Do not type a number that means something to you. This account has no hold window and no refusal limit, because one visitor could then work out amounts of others or lock everyone out.

## What stays public

- The addresses of the owner, agent, auditor and vendors.
- Who paid whom, when, and how many times.
- Memos. **Do not put anything sensitive in a memo.** With the AI approver, the memo is the purchase id.
- Anyone can open their own account and make a payment that looks like yours, with the same vendor and memo and an encrypted 0. A vendor should check the account number and decrypt what it really received.
- The vendor list, and whether the account is paused.
- Whether each limit is set, the period length, the waiting time and the length of the hold window. Not the limits themselves.
- Every time the owner sets a limit. Not what it was set to.
- Each payment's status (pending, released, vetoed), and who released or vetoed it, and when.
- Which payments were shared with the auditor, and when. Not the amounts.
- **The amount converted into or out of the encrypted token.** The token works this way; this contract cannot change it.

**Tip:** if you convert 1,000 and fund the budget right after, people will guess the budget is about 1,000. Convert and fund at different times and in different amounts. The same goes for a vendor who converts back right after being paid.

## What outsiders cannot tell from a payment

A payment that is paid at once, one that is held and one that is over a limit all succeed and leave the same kinds of records.

- **Measured on testnet:** comparable payments that were paid at once, held, over the per-payment cap or over the period cap used exactly the same execution gas. Releasing a small payment and a large one also cost the same.
- **Also measured on testnet, with the current contract:** with a hold window, a piece that was paid at once and one that was held used the same execution gas. So did two payments over the cap and one of an agent that was locked out.
- **Not measured on testnet:** a payment over the balance. The sample is one account in one run; the run with the first contract gave the same result for paid at once, held and over a cap. Tested locally: paid at once, held, over the balance and locked out left the same records and used the same amount of encrypted work, with and without a window.
- The first payment of a new period or a new hold window costs more. That depends on the clock, not on the amount.
- **Local chain only:** gas does differ there, because the simulator stores clear numbers.
- **Measured on testnet:** none of the encrypted amounts was found in clear in any transaction of the run.

This lasts until the owner vetoes, someone releases selectively, or a person with access talks. Setting the refusal limit again also gives a hint.

## What can be worked out

### By the agent

- **The per-payment cap.** The agent can try different amounts and check which ones moved 0. Tries over the cap cost only transaction fees. Tested locally: a cap of 500 was found in 10 tries.
- **The period cap.** Same method. Finding the exact number uses up the rest of that period's allowance. Tested locally: 31 tries for a cap of 1,000 USDC.
- **These two searches with a refusal limit.** The numbers above are without one. With a refusal limit, too many refusals lock the agent out, and it does not know how many that is: every further guess can be the last. The limit does not keep a cap secret from an agent that climbs from below and really pays. Tested locally with a limit of 2: such a climb put a cap of 500 between 496 and 504 and paid 2,319 to a vendor on the way. Then the account was locked. Use it together with a period cap and a hold window.
- **Whether it is locked out.** The contract does not announce it, but the agent can tell: an amount that went through before now moves 0. A new agent sees the same, because replacing the agent does not restart the count. It then knows that payments were refused before its time.
- **The hold threshold, if the vendor helps.** The vendor knows whether it was paid at once. If it tells the agent, for example by not delivering, the agent can search for the threshold. Every try is really paid or really held, so the owner can see it happening. Tested locally: finding a threshold of 250 USDC took 30 payments, with 3,060 USDC paid out and 4,557 USDC held. Tried locally with a threshold for one day: 30 payments on one day found it among 0 to 1,023 USDC, with 250 USDC paid out and 773 USDC held. 11 of the 30 were held, and those are what the owner can notice.
- **The amount of a vetoed payment.** The agent sees how much the balance goes up. This also works for a new agent who never saw that payment. If the balance goes up, the agent also learns that the payment did not fit under the hold threshold, without any help from the vendor. With a threshold for each payment, that means the threshold is below that amount. With a threshold for a window, it means the threshold is below that amount plus what had already gone out at once in that window. If the balance does not change, nothing was held: a payment that was accepted fitted under the threshold.
- **Earlier spending.** A new agent cannot open earlier payments, but it can read the total spent, which is their sum.

### By the vendor

- **A range for the hold threshold.** The vendor sees which payments arrive at once and which arrive later. With a threshold for each payment, it lies between the largest of the first kind and the smallest of the second. Tested locally: five payments narrowed a threshold of 500 to between 480 and 510. With a threshold for a window, everything that arrived at once in one window adds up to no more than the threshold. A held payment gives an upper limit only if the vendor knows what others received in that window.
- **How to get around it.** With a threshold for each payment, a vendor who knows it can ask the agent to split a bill into smaller ones, and only the period cap limits this. With a window, the pieces are added up and the rest is held. What is left is to stay under the threshold in every window, and to use one window's allowance just before it ends and the next one's just after.
- **What other vendors were paid at once, if the hold threshold is for a window.** All vendors share the allowance of a window. A vendor that knows the threshold and gets a small bill only at release knows that others already used most of it. Tested locally: with a threshold of 500 a day, a vendor could tell that another one had been paid 300. The period cap is shared in the same way. This needs an agent that pays every bill it gets.
- **Whether a payment was refused.** With no hold policy, receiving 0 says so. With a hold policy, receiving 0 at payment and 0 again at release says so. The vendor can call the release itself once the waiting time is over. If a refusal limit is set, a 0 does not prove that the amount was too large: the agent may be locked out because of earlier payments, also payments to other vendors.
- **The total spent, if it is the only vendor.** It can add up what it received.

- **The caps and the balance, by choosing what it bills.** Without a refusal limit, receiving 0 means "too much". A single 0 does not say which limit it hit, but a series narrows it down. A refusal limit cuts the series short, and then locks the agent out for every vendor until the owner sets it again. So a vendor can also use bills over a limit to stop an agent that pays every bill. This needs an agent that pays every bill it gets, as `agent-pay.ts` does. The AI approver pays only bills that match a purchase, which stops most of it. Tried locally, without a refusal limit:
  - 10 bills found a cap of 137 USDC to the nearest USDC. 7 were refused, and the vendor was paid 401 USDC along the way. With a hold policy it also takes 10 bills, only slower.
  - 9 bills put a balance of 740 USDC between 687 and 764. The first 8 were refused and cost the vendor nothing.

### By the auditor

Sharing totals gives away more than two numbers:

- Balance + total spent = the net amount the owner put in.
- Two snapshots: the difference is what was spent in between. With one payment in between, that is its exact amount.
- If the totals and all payments but one are shared, the last one follows by subtraction.
- **A snapshot before and after a veto:** the balance goes up by exactly the held amount, even if that payment was never shared. If it does not go up, nothing was held. A few of these narrow down the hold threshold. Tried locally: a held 777 was found, and a threshold of 500 was put between 480 and 510. This was with a threshold for each payment. With a window, the auditor also has to know what went out at once before it in the same window. Other payments or funding in between blur it. Share snapshots at fixed times, not right around a veto.

- **A replaced agent and one snapshot.** The old agent still knows the last totals from its time, which is as good as a snapshot. If the auditor gets one after the new agent's first payment, the two together know that payment's amount. Tried locally. Wait until the new agent has made several payments.

Before sharing totals, assume the auditor also learns these.

### By everyone

- **A veto suggests the payment was held.** The amount stays encrypted. The contract also lets the owner veto a payment that was already paid in full, so a veto is not proof.
- **Selective release does the same.** If someone releases only the held payments, everyone can see which those were. That is why the agent program releases everything that is due. The contract cannot stop others from choosing.
- **A vendor that converts back after every payment gives its amounts away.** Converting is public. If it converts everything right after each payment and each release, everyone can read the exact amounts, see which payment arrived late or not at all, and narrow down the hold threshold. Tried locally. Converting once after several payments shows only the sum.
- **Setting the refusal limit again suggests that the agent was locked out.** It is the only way to unlock it, and everyone sees it. It does not say which payments were refused, and it is not proof: the owner can set it at any time. It also tells whoever holds the agent's key that it has new tries. If the key may be stolen, replace the agent first.

## Known limits

### Access and disclosure

1. **Access cannot be taken back.** A replaced agent keeps what it could already read. An auditor keeps what was shared.
2. **Anyone with access can pass it on.** They can give another address access, or make the number readable by everyone, without the owner's consent. Encryption keeps out people who were not given access. It does not control people who were.
3. **A replaced agent can still read the last balance, total spent and spent this period it already knew**, each until the contract next rewrites it. Funding or taking money back closes only the balance. A veto or a release closes the balance and the total spent. The next payment closes all three.

### Hold and veto

4. **"Vetoed" does not mean the money came back.** With a hold policy, a small payment that was already paid can also be vetoed. Nothing returns, and the vendor keeps the money.
5. **An auditor cannot see how much of a payment was held.** For a shared payment marked "vetoed", the auditor cannot tell from the payment alone whether it was paid. Use the totals snapshot to reconcile, but see [what snapshots around a veto show](#by-the-auditor).
6. **The owner has to act in time.** If nobody vetoes, anyone can release once the waiting time is over. The [owner page](../web/owner.html) shows waiting payments and sends the veto. It can notify the owner only while it is open in a browser; nothing arrives when it is closed.
7. **Replacing the agent or removing a vendor does not cancel waiting payments, and a pause does not stop the waiting time.** Use this order: pause, replace the agent, veto the suspicious payments one by one, set a new hold threshold, unpause. Before you unpause, look at every payment that is still waiting: anyone may be able to release it at once. If you veto first, the old agent can read from the balance which payments were held and narrow down the threshold. The new agent can read the same, which is why the threshold should change.
8. **Vendors carry a delay.** Until a held payment is released, the owner can still veto it, even after the waiting time. A vendor should not treat it as received.
9. **Below the threshold there is no delay.** A stolen agent key can still pay listed vendors small amounts. It can pay nobody else, so the thief works with one of them, for example through false bills. The secret threshold makes them guess, and every guess that is too high is held, where the owner can see it, or moves 0 if it is over a cap; [the vendor's receipts help them guess](#by-the-vendor). With a window, that is at most the threshold in each window, and up to twice the threshold in a short time around the moment a new window starts. Without a window, only the period cap limits it, if one is set.

### Period cap

10. **Up to twice the cap can go out in a short time**, by spending just before and just after a period ends.
11. **A veto does not give the period allowance back.**
12. **"Spent this period" can be out of date.** After a new period starts, it shows the old number until the next payment, or until the owner sets the period cap again.

### Money and keys

13. **"Released" does not prove that the vendor was paid.** If the token moves less than asked, the vendor gets less or nothing and the rest goes back to the budget. The payment cannot be released again; the agent has to pay it again. The vendor should check what it received. Two examples:
    - The issuer freezes the contract's balance. Tested locally with a freezable test token.
    - The token limits how much one holder may have. A stranger can send the vendor a little to bring it near the limit, then release: a held payment of 3,900 went back to the budget this way. Tried locally.

    When a release is refused, the balance goes up by the held amount, so the current agent learns it, as after a veto. A token that takes a fee on transfers and reports less than what left the contract cannot be used.

14. **All accounts share one pool of tokens.** An issuer that acts against another account can only act on the whole pool, so your money can be hit. Tried locally: under a freeze of 1,000 meant for account A, A could still take all of its 1,000 out, while a held payment of 900 from account B did not reach its vendor and went back to B's budget.
15. **The testnet token has a block list and can be upgraded.** It reported that our contract is not blocked. If it were, funding, payments, releases and taking money back would all fail for every account until it is unblocked. Only the veto would still work. No books change and no money is lost (simulated read-only against the testnet token, and run locally). The token also has a pause function; when we looked, no address was set that could use it. The token interface in the Zama SDK shows no freeze and no holding limit; we have not read the token's code on chain. For what an upgrade means for privacy, see [above](#three-parties-the-table-leaves-out).
16. **Taking everything back can move 0.** Asking for more than the balance moves 0, and the transaction still succeeds. An agent can cause this by paying one tiny unit just before. Tried locally. Pause first, take the money back, then decrypt the balance to check.
17. **Only the funding function counts.** Tokens sent to the contract with a plain transfer are not credited and cannot be recovered.
18. **There is no way to change the owner or close an account.** If the owner's key is lost, the unspent budget stays in the contract. If it is stolen, the thief can take it.
19. **One token, and no upgrades.** A new version needs a new deployment. Old records and auditor access stay behind.
20. **Total spent includes money still waiting.** It may be higher than what vendors have received.

### How far this has been tested

21. **Testnet only, with test tokens that have no value.** Do not use it with real money.
22. **No third-party review has been done.**
23. **Local tests simulate encryption.** Only the testnet runs used real encryption.
24. **Decrypted numbers in our evidence need a key to reproduce.** Anyone can check the transactions, gas and access lists; the decrypted values rely on our record.
25. **The website's live check trusts one public node.** If that node lied, the page could show a false "Refused". To be sure, read the contract through another node.
26. **It depends on the Zama Protocol** to compute on encrypted numbers and to decrypt only for those on the access list.
