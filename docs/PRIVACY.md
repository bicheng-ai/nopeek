# Privacy

NoPeek hides **amounts and limits**. It does not hide **who pays whom, or when**.

This page lists what each person can see, what stays public, what can be worked out anyway, and what the project cannot do yet.

- "Tested locally" means a test in [`test/AgentBudget.ts`](../test/AgentBudget.ts) on a simulated chain.
- "Measured on testnet" means the run recorded in [`evidence/bsc-testnet.json`](../evidence/bsc-testnet.json).

## Who can decrypt what

| Data                                                    | Owner           | Agent                                | Vendor                                       | Auditor                                    | Everyone else |
| ------------------------------------------------------- | --------------- | ------------------------------------ | -------------------------------------------- | ------------------------------------------ | ------------- |
| Balance                                                 | Yes             | Yes                                  | No                                           | Only a shared snapshot                     | No            |
| Total spent                                             | Yes             | Yes                                  | No, but see [below](#what-can-be-worked-out) | Only a shared snapshot                     | No            |
| Spent this period                                       | Yes             | Yes                                  | No                                           | No                                         | No            |
| Per-payment cap, period cap                             | Yes             | No, but it can find them             | No                                           | No                                         | No            |
| Hold threshold                                          | Yes             | No, but it can sometimes find it     | No, but it can narrow it down                | No                                         | No            |
| Accepted amount of a payment (paid now + held)          | Yes             | Payments made while it was the agent | Only when no hold policy is set              | Only shared payments                       | No            |
| Held part of a payment                                  | Yes             | No, but a veto shows it              | No, but it sees what arrives and when        | No                                         | No            |
| What the vendor actually receives, transfer by transfer | Can work it out | No                                   | Yes, its own                                 | No                                         | No            |
| Amounts the owner puts in or takes back                 | Yes             | Can work it out from the balance     | No                                           | Can work out the net total from a snapshot | No            |

On testnet, someone with no role tried 26 values and was refused every time. In total, 39 attempts by people without access were refused. The Zama SDK refused them after checking the on-chain access list. **We have not tried** sending requests straight to Zama's decryption service without the SDK.

## What stays public

- The addresses of the owner, agent, auditor and vendors.
- Who paid whom, when, and how many times.
- Memos. **Do not put anything sensitive in a memo.**
- The vendor list, and whether the account is paused.
- Whether each limit is set, the period length and the waiting time. Not the limit amounts.
- Each payment's status (pending, released, vetoed), and who released or vetoed it, and when.
- Which payments were shared with the auditor, and when. Not the amounts.
- **The amount converted into or out of the encrypted token.** The token works this way; this contract cannot change it.

**Tip:** if you convert 1,000 and fund the budget right after, people will guess the budget is about 1,000. Convert and fund at different times and in different amounts. The same goes for a vendor who converts back right after being paid.

## What outsiders cannot tell from a payment

A payment that is paid at once, one that is held and one that is over a limit all succeed and leave the same kinds of records.

- **Measured on testnet:** 10 comparable payments used exactly the same execution gas (1,442,673): 3 paid at once, 4 held, 2 over the per-payment cap, 1 over the period cap. Releasing a small payment and a large one also cost the same (407,791).
- **Not measured on testnet:** a payment over the balance. The sample is one account in one run.
- **Local chain only:** gas does differ there, because the simulator stores clear numbers.
- **Measured on testnet:** 17 encrypted amounts were searched for in all 30 transactions. None was found in clear.

This lasts until the owner vetoes, someone releases selectively, or a person with access talks.

## What can be worked out

### By the agent

- **The per-payment cap.** The agent can try different amounts and check which ones moved 0. Tries over the cap cost only transaction fees. Tested locally: a cap of 500 was found in 10 tries.
- **The period cap.** Same method. Finding the exact number uses up the rest of that period's allowance. Tested locally: 31 tries for a cap of 1,000 USDC.
- **The hold threshold, if the vendor helps.** The vendor knows whether it was paid at once. If it tells the agent, for example by not delivering, the agent can search for the threshold. Every try is really paid or really held, so the owner can see it happening. Tested locally: finding a threshold of 250 USDC took 30 payments, with 3,060 USDC paid out and 4,557 USDC held.
- **The amount of a vetoed payment.** The agent sees how much the balance goes up. This also works for a new agent who never saw that payment. If the balance goes up, the agent also learns that the hold threshold was below that amount, without any help from the vendor.
- **Earlier spending.** A new agent cannot open earlier payments, but it can read the total spent, which is their sum.

### By the vendor

- **A range for the hold threshold.** The vendor sees which payments arrive at once and which arrive later. The threshold lies between the largest of the first kind and the smallest of the second. Tested locally: five payments narrowed a threshold of 500 to between 480 and 510.
- **How to get around it.** A vendor who knows the threshold can ask the agent to split a bill into smaller ones. The period cap is what limits this.
- **Whether a payment was over a limit or the balance.** With no hold policy, receiving 0 says so. With a hold policy, receiving 0 at payment and 0 again at release says so. The vendor can call the release itself once the waiting time is over.
- **The total spent, if it is the only vendor.** It can add up what it received.

### By the auditor

Sharing totals gives away more than two numbers:

- Balance + total spent = the net amount the owner put in.
- Two snapshots: the difference is what was spent in between. With one payment in between, that is its exact amount.
- If the totals and all payments but one are shared, the last one follows by subtraction.

Before sharing totals, assume the auditor also learns these.

### By everyone

- **A veto suggests the payment was held.** The amount stays encrypted. The contract also lets the owner veto a payment that was already paid in full, so a veto is not proof.
- **Selective release does the same.** If someone releases only the held payments, everyone can see which those were. That is why the agent program releases everything that is due. The contract cannot stop others from choosing.

## Known limits

### Access and disclosure

1. **Access cannot be taken back.** A replaced agent keeps what it could already read. An auditor keeps what was shared.
2. **Anyone with access can pass it on.** They can give another address access, or make the number readable by everyone, without the owner's consent. Encryption keeps out people who were not given access. It does not control people who were.
3. **A replaced agent can still read the current balance and total spent** until the next action that changes them, such as a payment or funding.

### Hold and veto

4. **"Vetoed" does not mean the money came back.** With a hold policy, a small payment that was already paid can also be vetoed. Nothing returns, and the vendor keeps the money.
5. **An auditor cannot see how much of a payment was held.** For a shared payment marked "vetoed", the auditor cannot tell from the payment alone whether it was paid. Use the totals snapshot to reconcile.
6. **The owner has to act in time.** If nobody vetoes, anyone can release once the waiting time is over.
7. **Replacing the agent or removing a vendor does not cancel waiting payments.** Pause first, then veto each one.
8. **Vendors carry a delay.** Until a held payment is released, the owner can still veto it, even after the waiting time. A vendor should not treat it as received.
9. **Below the threshold there is no delay.** A stolen agent key can still pay listed vendors small amounts, up to the period cap if one is set.

### Period cap

10. **Up to twice the cap can go out in a short time**, by spending just before and just after a period ends.
11. **A veto does not give the period allowance back.**
12. **"Spent this period" can be out of date.** After a new period starts, it shows the old number until the next payment, or until the owner sets the period cap again.

### Money and keys

13. **A token that can be frozen would break releases.** Release does not check how much the token really moved. If the issuer freezes the contract's balance, a release can be marked done while the vendor receives nothing, and that money is stuck for good. Tested locally with a freezable test token. **This must be fixed before using such a token.**
14. **The testnet token has a block list and can be upgraded.** It reported that our contract is not blocked. We have not tested what happens if it were.
15. **Only the funding function counts.** Tokens sent to the contract with a plain transfer are not credited and cannot be recovered.
16. **There is no way to change the owner or close an account.** If the owner's key is lost, the unspent budget stays in the contract. If it is stolen, the thief can take it.
17. **One token, and no upgrades.** A new version needs a new deployment. Old records and auditor access stay behind.
18. **Total spent includes money still waiting.** It may be higher than what vendors have received.

### How far this has been tested

19. **Testnet only, with test tokens that have no value.** Do not use it with real money.
20. **No third-party review has been done.**
21. **Local tests simulate encryption.** Only the testnet run used real encryption.
22. **Decrypted numbers in our evidence need a key to reproduce.** Anyone can check the transactions, gas and access lists; the decrypted values rely on our record.
23. **It depends on the Zama Protocol** to compute on encrypted numbers and to decrypt only for those on the access list.
