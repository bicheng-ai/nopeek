# NoPeek

[简体中文](README.zh-CN.md)

**Give an AI agent an encrypted budget. It pays on its own, and you still have time to say no to a large payment.**

Runs on BNB Smart Chain testnet, built on the Zama Protocol. Testnet only: do not use it with real money.

- Live demo: https://bicheng-ai.github.io/nopeek/. You hold the agent's key: steal from it, then say no as the owner. No wallet needed.
- Your own account: https://bicheng-ai.github.io/nopeek/owner.html. Needs MetaMask and test BNB.
- Source repository: https://github.com/bicheng-ai/nopeek

## The problem

AI agents are starting to pay for data, APIs and services by themselves. Handing one a wallet has two problems:

1. **It can pay wrongly.** By the time you notice, the money is gone.
2. **The chain is public.** Competitors and suppliers can read how much budget the agent has and what it pays for each thing.

NoPeek puts limits on the agent and keeps the amounts and the limits encrypted. The contract behind it is named `AgentBudget`.

## How it works

1. The owner opens an account for an agent and lists the vendors it may pay.
2. The owner funds the account with an encrypted amount.
3. The owner can set three encrypted limits. Set them before funding, because an unset limit stops nothing:
   - the most a single payment may be;
   - the most the agent may spend in one period;
   - a hold threshold: anything above it waits before the vendor gets it.
4. The agent pays. The contract checks the encrypted amount against the encrypted balance and limits without decrypting them.
   - **Over the balance, the per-payment cap or the period cap:** the transaction still succeeds, but the amount moved is 0. A failed transaction would tell outsiders something about the limits.
   - **At or under the hold threshold:** the vendor is paid at once.
   - **Above the hold threshold:** the money leaves the budget and waits in the contract.
5. While a payment waits, the owner can veto it and the money returns to the budget. Once the waiting time is over, anyone can release it to the vendor. The owner can still veto until someone does.
6. The owner can let an auditor read chosen payments, or a snapshot of the current totals. The auditor starts with no access.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), including [what mainnet needs](docs/ARCHITECTURE.md#extending-it-and-what-mainnet-needs).

## Who sees what

| Data                                                   | Owner  | Agent                      | Vendor                                                                           | Auditor              | Everyone else |
| ------------------------------------------------------ | ------ | -------------------------- | -------------------------------------------------------------------------------- | -------------------- | ------------- |
| Balance, total spent                                   | Yes    | Yes                        | Not directly                                                                     | Shared snapshot only | No            |
| Payment amounts                                        | Yes    | Those made while in charge | Only what it receives                                                            | Shared payments only | No            |
| The three limits                                       | Yes    | Not directly (see below)   | Not directly                                                                     | Not directly         | No            |
| Which payments were held, and how much                 | Yes    | Not directly (see below)   | Only from what it receives: the amount once released, never for a vetoed payment | Not directly         | No            |
| Who pays whom, when, memos, vendor list, veto, release | Public | Public                     | Public                                                                           | Public               | Public        |
| Amounts converted into or out of the encrypted token   | Public | Public                     | Public                                                                           | Public               | Public        |

"No" and "not directly" mean the person cannot decrypt the value. Some values can still be **worked out**:

- An agent can find the caps by trying amounts.
- A vendor can narrow down the hold threshold from what it receives, and the caps and the balance by choosing the amounts it bills.
- An auditor who gets a snapshot before and after a veto can learn the held amount.
- If a vendor converts back to ordinary USDC after every payment, everyone can read what it was paid.

Two parties the table leaves out:

- **Whoever controls the token.** Its owner can let somebody read every amount that passed through it, past ones too, and work out balances from them. Nobody had been given that access when we looked on 24 December 2026. Whoever can upgrade the token can do the same, and can also take the money of all accounts. The testnet token can be upgraded.
- **The AI model provider**, if you use the AI approver, sees the bills it is asked about and their purchases in clear.

[docs/PRIVACY.md](docs/PRIVACY.md) lists every case we know of.

## Testnet evidence

The contract was deployed and run end to end on BSC testnet (chain ID 97) on 22 December 2026 (UTC). **That run used the first version.** The website now uses a newer one, deployed on 25 December 2026: [what changed](docs/ARCHITECTURE.md#the-deployed-versions).

- First contract, used for this run: [`0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f`](https://testnet.bscscan.com/address/0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f), source [verified on Sourcify](https://repo.sourcify.dev/97/0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f)
- Current contract, used by the website: [`0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF`](https://testnet.bscscan.com/address/0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF). Source not yet verified on an explorer
- Demo desk, which lets visitors pay without a wallet: [`0x88855C157a0ddA26c5325c02bE94222aA035D3ed`](https://testnet.bscscan.com/address/0x88855C157a0ddA26c5325c02bE94222aA035D3ed). Source not yet verified on an explorer
- Token: Zama's test token cUSDCMock, [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78)

The amounts below are test data that we publish on purpose. On the explorer they are encrypted, except the conversion.

| Step                                          | Amount            | Transaction                                                                                                      |
| --------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| Deploy the contract                           | none              | [0x049e4384…](https://testnet.bscscan.com/tx/0x049e43840aba5b3afb9e8f935fe4dfb42fb9bac0e8e97d3354dba1993f7de166) |
| Convert test USDC into the encrypted token    | 500, **public**   | [0x903f2db4…](https://testnet.bscscan.com/tx/0x903f2db41bdad282777ef4257c55a704cd61d00224f2fd749697aa76b3a5cab1) |
| Owner funds the budget                        | 300.123457        | [0x93f09f69…](https://testnet.bscscan.com/tx/0x93f09f698eb473ae0ac56a018d83894062045f8585aaa237ec75c4adb759c734) |
| Agent pays, under the threshold: paid at once | 3.210001          | [0x40399e38…](https://testnet.bscscan.com/tx/0x40399e38416972ac188513fdd88652fd5065f2fbfb77686782dcdca510fe832d) |
| Agent pays, above the threshold: held         | 20.250003         | [0xab8863b3…](https://testnet.bscscan.com/tx/0xab8863b3289a9fa1103b094b3342f57abc8959e21818531f9a4786d0ac612bed) |
| Agent pays, above the threshold: held         | 30.330007         | [0x330ebae3…](https://testnet.bscscan.com/tx/0x330ebae317c25edc9be115207a325b99ed7456063be4ee85e3a37d490f28bba1) |
| Owner vetoes that 30.330007 payment           | 30.330007 returns | [0x62567e8d…](https://testnet.bscscan.com/tx/0x62567e8d02387c6eb8d29e8a2489d5a73c209097a54b9db4c941122dfbad2312) |
| Agent asks for 60.000011, over the 50 cap     | 0 moved           | [0x2cdc4414…](https://testnet.bscscan.com/tx/0x2cdc4414aa4ac5db6d9a7d9a35f2a0fc02b98cf26846df922243dcde7f3204b0) |
| Agent releases the other 8 payments together  | encrypted         | [0x81378447…](https://testnet.bscscan.com/tx/0x81378447f69095afbf90ceb13c3c91aa36a77e8d05b5a0eecd3ac4f5c59e12da) |
| Owner shares two payments with the auditor    | none              | [0xe35c8880…](https://testnet.bscscan.com/tx/0xe35c88804cd953e2cd81169af7473b5299b348a906f193748bfcf2ce764f34ba) |
| Owner shares a snapshot of the totals         | none              | [0xd87de400…](https://testnet.bscscan.com/tx/0xd87de40039be2946104083942ddd45fe8a8a22bada04f7796cf587874fa2b1ae) |

What the full record shows ([evidence/bsc-testnet.json](evidence/bsc-testnet.json)):

- All 30 transactions succeeded, including the payments that moved 0.
- 92 checks matched what we expected; 75 of them compare a decrypted number with the expected one.
- 39 decryption attempts by people without access were refused by the Zama SDK.
- None of the 17 encrypted amounts appears in clear in any of the 30 transactions. The public 500 does, which shows the search works.
- 10 comparable payments (paid at once, held, over a cap) used exactly the same execution gas.

Anyone can check the transactions, the gas and the access lists. The decrypted numbers need the right key, so for those you rely on our record.

What this run did not cover:

- The 39 refusals came from the Zama SDK after it checked the on-chain access list. Sending requests straight to the decryption service has not been tried.
- The first nine payments ran through the agent program's full unattended flow, started by our end-to-end script. The last three called its payment function one at a time. Starting the agent program on its own with real bills has not been tried.
- Pausing, replacing the agent or auditor, and paying more than the balance were tested locally only.

### Second run, with the current contract

The current contract went through the same run and more on 25 December 2026 (UTC). The record is [evidence/bsc-testnet-2.json](evidence/bsc-testnet-2.json):

- [Deployed](https://testnet.bscscan.com/tx/0xf28e28e2954c5fe5d7f438a10f9363db6121fa8260c85cbdf86fc0d5ef4719d2) from the source in this repository. All 41 transactions succeeded, all 104 checks matched, and 43 decryption attempts without access were refused.
- With a stolen agent key, an amount split into three pieces was still held at the third, and the owner took it back.
- With a stolen agent key, two guesses above the cap locked the agent out until the owner unlocked it.
- None of the encrypted amounts appears in clear in any transaction.

The owner page was also used from start to finish on this contract, with a test wallet standing in for MetaMask: open an account, limits, money, a payment of 40 held, said no, 40 back. MetaMask itself has not been tried.

## Run the tests

You need Node.js and npm. We ran everything on Node 26.15.1 with npm 11.21.3. `package.json` asks for Node 22.23.4 or newer; we have not tried other versions.

```sh
npm install --ignore-scripts
npm test
```

- `npm test` runs 233 tests in a few minutes: 107 for the contracts, on a local simulated chain; 30 for the AI approver, with made-up model replies; 93 for the payment program and the tools for AI agents, with a fake node and wallet; 2 for the lock files; and 1 for the record of the deployed contract. No keys or settings file are needed. The first run may need internet access to download the Solidity compiler.
- The local chain **simulates** encryption. The testnet run above is the one that uses real encryption.
- The install worked in a fresh copy of this repository. The tests also pass in a copy that has nothing compiled yet.
- `npm install` lists 13 high-severity warnings. They come from the Hardhat development tools. The website has none. Do not run the `npm audit fix --force` that npm suggests: it replaces Hardhat 3 with version 2, which does not fit this project.
- **To try somebody else's pull request, use a fresh copy without `.env`**, best on another computer or a virtual machine. Installing and testing it runs their code.

The website has its own folder:

```sh
cd web
npm install --ignore-scripts
npm test
npm run build
```

That runs 128 more tests and writes the site to `web/dist`.

Other commands we ran:

```sh
npm run build:ts                                # compiles the contracts, then checks the types
npx hardhat test --build-profile production     # same 233 tests, compiled with the optimizer as on testnet
```

Every push and pull request is set to run these checks and the linter on GitHub ([ci.yml](.github/workflows/ci.yml)).

### Connect your AI

For Claude and other apps that take MCP servers. The AI gets three tools: pay a bill, see what became of it, release what is due.

1. Make a new wallet for the AI, for tests only, with about 0.05 test BNB: below 0.02 it pays nothing. Your own wallet needs test BNB too. The [faucet](https://www.bnbchain.org/en/testnet-faucet) is free but wants to see 0.002 real BNB in the wallet that asks, so ask with a wallet that has it and send the test BNB on. Open an account for the AI on the [owner page](https://bicheng-ai.github.io/nopeek/owner.html), with a vendor, limits and test money.
2. Get the code. You need Git and Node.js 22.23.4 or newer, which brings npm:

   ```sh
   git clone https://github.com/bicheng-ai/nopeek
   cd nopeek
   npm install --ignore-scripts
   ```

3. In that folder, make a file named `agent.env` with these two lines. The key is the one of the AI's wallet, **never the owner's**. Write `0x` in front of it, MetaMask shows it without. On Windows, check that the file is not saved as `agent.env.txt`:

   ```
   BSC_TESTNET_RPC_URL=https://bsc-testnet-dataseed.bnbchain.org
   AGENT_PRIVATE_KEY=0x…
   ```

4. On the owner page, open "Connect your AI" and copy the text into the MCP settings of your app. Put the full path of the folder in both places that say `<folder>`, on Windows with `/` and not `\`. In the Claude desktop app the place is Settings, Developer, Edit Config. If that file already has an `mcpServers` part, add only the `nopeek` entry to it.
5. Quit the app completely and open it again. If `nopeek` does not connect, the reason is in `mcp-server-nopeek.log` (Windows: `%APPDATA%\Claude\logs`, Mac: `~/Library/Logs/Claude`). Then give the AI a bill with a number, an amount and the address of a vendor on your list. If it says that the amount cannot be read yet, let it ask again after a minute. If that keeps happening, check the clock of your computer: the decryption service turns away a request from a clock that is a few seconds fast.

### Run the agent program

Deploying, or running the agent program, needs your own RPC address and new test-only keys: the owner's key to deploy, the agent's key to pay. Both wallets need test BNB for gas. Put `BSC_TESTNET_RPC_URL` and `OWNER_PRIVATE_KEY` in a file named `.env`, and deploy with `npm run deploy:bscTestnet`.

Before you start:

- **Keep the owner's key away from the agent.** The limits and the veto protect you only while the agent cannot reach that key. Best is another computer, with only `BSC_TESTNET_RPC_URL` and `AGENT_PRIVATE_KEY` in its `.env`. On the same computer, put those two in `agent.env` and set `DOTENV_CONFIG_PATH=agent.env` before you start the program; that keeps the key out of the program, not away from someone who can read your files. The program stops if it finds `OWNER_PRIVATE_KEY`, or if the agent wallet is the owner of the account.
- The program reads the address and the interface of the contract from `ignition/deployments/chain-97`. This repository has them for our contract. `npm run clean` deletes them, and `git restore ignition` brings them back. **If you deployed a contract of your own, copy that folder** from the computer that deployed, with its `artifacts`. It holds no key. Do not deploy on the agent's computer, and never bring the owner's key. In a copy with your own contract, `test/deployment.ts` fails: it compares the record with our website.
- It needs an account that is already open and funded, with the vendor on its list. You give it the account number as an argument. There is no ready-made setup script for your own wallets yet; the calls are in `scripts/run-bsc-testnet.ts`.
- The agent wallet must stay at 0.02 tBNB or more. Below that, the program stops. It signs for 1.2 times the gas the node estimates, and refuses an estimate above 10,000,000.
- **Keep your own bills out of git.** The lists in `scripts/` are public examples that pay our test vendor. Put yours in a folder named `private/`, which git leaves out, and run `node scripts/agent-pay.ts <accountId> private/bills.json`.
- A bill list names its contract and account, as [`scripts/bills.json`](scripts/bills.json) does: `{ "contract": …, "accountId": …, "bills": […] }`. A list for another contract or account, or one that names none, is not paid.
- Amounts are whole numbers in millionths of a USDC: 5 USDC is `5000000`. A bill that says `5` pays 0.000005, and it is not paid again. To pay the rest, add a bill with a new memo.
- It checks the whole list before the first payment. A bad amount or address, or the same memo twice, stops it with nothing paid. Memos may use lower-case letters, digits, `_` and `-`, up to 32 characters.
- A bill whose memo is already on chain for the account is not paid again, so the same list can be run again. A new bill needs a new memo.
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

### Run the AI approver

The AI approver (`node scripts/agent-ai.ts <accountId>`) adds a step before paying. It needs `ANTHROPIC_API_KEY` in a file named `ai.env`:

- It reads your `purchases.json` and `inbox.json` from `private/` and stops without that folder. `--sample` pays from the public lists in `scripts/` instead. `--decide-only` asks the model and pays nothing; without `private/` it uses the public lists.
- The program matches each bill to a purchase in `purchases.json`: the item text, the vendor and the amount must be exactly the ones in it. The model then reads each bill that is left, one at a time, and can only say no, for example because the note says the order was cancelled. So a model that has been fooled can only pay for what you ordered, at the price you agreed.
- A bill that is not paid stops only itself. The program lists it as NOT PAID with the reason, ends with exit code 1, and still pays the others. A second bill for a purchase that is already paid is only mentioned.
- Nothing here checks that the goods arrived: list a purchase only when it may be paid.
- The purchase list names its contract and account. The program stops if you run it for another one, because the list would be paid twice.
- Each purchase has its own id, which goes on chain as the **public** memo. A purchase is paid once, even if it is billed again under another number. To pay a refused or vetoed purchase again, first do the check above. Then give it a new id and take the old one off the list.
- Two purchases with the same item, vendor and amount are not accepted, because an old bill could then be paid from the second one. Write the month or an order number into the item.
- Take bills that were turned down out of the inbox. Otherwise the model is asked again, and charged for, on every run. Once three bills for one purchase were turned down or got no answer, the rest are not sent to the model. Server errors do not count, but no more than 10 are ever sent. A call without an answer is given up after 120 seconds and tried up to 3 times.
- Bills and purchases go in clear to the model provider (Anthropic). A full run also writes them to an `evidence/ai-run-….json` file, which git ignores. Bills that fit no purchase are not sent to the provider.

### Moving to a new contract

A new contract does not know the old payments, so an old list would be paid again in full.

1. Stop the payment program. On the old account, release or veto every waiting payment: anyone could still release it later.
2. Pause the old account and take the money back.
3. Keep a copy of `ignition/deployments/chain-97`, then deploy with `npm run deploy:bscTestnet -- --reset`. On the computer that deployed, without `--reset` it says "Nothing new to deploy" and keeps the old address. A fresh copy deploys a new contract either way.
4. Write a new list that names the new contract and account and holds only unpaid bills.

## Project layout

| Path                                            | What it is                                                                                                                                                                                                                                                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/GuestDesk.sol`                       | Lets website visitors pay from a shared test account without a wallet                                                                                                                                                                                                        |
| `contracts/AgentBudget.sol`                     | The contract                                                                                                                                                                                                                                                                 |
| `contracts/mocks/`                              | Test tokens, for local tests only                                                                                                                                                                                                                                            |
| `test/AgentBudget.ts`                           | 79 local contract tests, including tests that pin down known limits                                                                                                                                                                                                          |
| `test/GuestDesk.ts`                             | 19 local tests of the demo desk                                                                                                                                                                                                                                              |
| `test/access-rules.ts`                          | 9 local tests of who can decrypt what                                                                                                                                                                                                                                        |
| `test/ai-approver.ts`, `test/agent-pay.ts`      | 30 tests for the AI approver, 93 for the payment program and the tools for AI agents                                                                                                                                                                                         |
| `test/lockfiles.ts`                             | 2 tests: every package comes from the npm registry, under its own name                                                                                                                                                                                                       |
| `test/deployment.ts`                            | 1 test: the repository carries the address and the interface of the contract that the website uses                                                                                                                                                                           |
| `scripts/agent-pay.ts`                          | The agent's payment program                                                                                                                                                                                                                                                  |
| `scripts/agent-ai.ts`                           | An AI approver that can stop a bill before it is paid. **Tested with made-up replies only: it has not run with a real model yet**, and the testnet run did not use it                                                                                                        |
| `scripts/mcp.ts`                                | Payment tools for any AI agent that speaks MCP: pay a bill, see what became of it, release what is due                                                                                                                                                                       |
| `scripts/fooled-agent.ts`                       | Gives a real AI a false bill on testnet and records what happens                                                                                                                                                                                                             |
| `scripts/setup-desk.ts`, `scripts/guest-try.ts` | Set up the demo desk; one complete visit to it                                                                                                                                                                                                                               |
| `scripts/run-bsc-testnet.ts`                    | Our end-to-end testnet run. It sends transactions and overwrites the evidence file. It only works with our five test wallets, whose addresses are fixed in the script                                                                                                        |
| `ignition/modules/`                             | Deployment                                                                                                                                                                                                                                                                   |
| `evidence/bsc-testnet.json`                     | Record of the testnet run                                                                                                                                                                                                                                                    |
| `evidence/bsc-testnet-2.json`                   | Record of the second testnet run, with the current contract                                                                                                                                                                                                                  |
| `evidence/fooled-agent.json`                    | A real AI (Claude) sent 38.40 for work nobody ordered. The contract held it and the owner took it back                                                                                                                                                                       |
| `evidence/guest-desk.json`                      | Record of setting up the demo desk                                                                                                                                                                                                                                           |
| `docs/`                                         | [Architecture](docs/ARCHITECTURE.md), [privacy](docs/PRIVACY.md)                                                                                                                                                                                                             |
| `web/`                                          | The website: an animation based on the testnet run (the order was changed, and the ending without a veto never happened), a live look at the contract, a payment you can steal and stop yourself without a wallet, and an owner page for your own account (`web/owner.html`) |

## Known limits

- **Amounts are hidden, identities are not.** Addresses, times, memos and the vendor list are public.
- **A veto is public.** People will read it as "this payment was held".
- **The limits are not firm secrets from the agent, the vendor or the auditor.** They limit spending; do not count on them staying unknown.
- **Access cannot be taken back.** Once someone can decrypt a value, they always can, and they can pass it on.
- **Sharing totals reveals more than the totals.** An auditor can subtract and work out some payments you did not share.
- **A short waiting time is weak protection.** The owner has to notice and veto in time, and there is no notification yet.
- **Whoever controls the token controls the money.** A token that turned hostile could give the money of all accounts to somebody else. A token that takes a fee and reports less than it took cannot be used.
- **"Released" does not prove that the vendor was paid.** If the token moves less than asked, for example because a balance is frozen, the rest goes back to the budget. The vendor should check what it received.
- **All accounts share one pool of tokens.** If the issuer acts against another account, your money can be hit.
- **No upgrade, no change of owner, one token.** If the owner's key is lost, the unspent budget stays in the contract.
- **No third-party review has been done.** If you find a problem, please [report it privately](SECURITY.md).

The full list is in [docs/PRIVACY.md](docs/PRIVACY.md).

## License

[BSD-3-Clause-Clear](LICENSE). It grants no patent rights. The project started from Zama's Hardhat template, which has the same license.

## Credits

| Package or project                                                                        | Used for                                     | License            |
| ----------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------ |
| `@fhevm/solidity` 0.14.9 (Zama)                                                           | Encrypted types and operations in Solidity   | BSD-3-Clause-Clear |
| `@zama-fhe/sdk` 3.10.0 (Zama)                                                             | Encrypting and decrypting in the scripts     | BSD-3-Clause-Clear |
| `@fhevm/hardhat-plugin-v3` 0.14.1 (Zama)                                                  | Local simulated chain for tests              | BSD-3-Clause-Clear |
| `@openzeppelin/confidential-contracts` 0.5.3                                              | ERC-7984 encrypted token standard, safe math | MIT                |
| `@openzeppelin/contracts` 5.6.1                                                           | Reentrancy guard                             | MIT                |
| Hardhat 3.25.0, viem 2.58.15                                                              | Build, test, deploy, chain access            | MIT                |
| [AgentPurse](https://github.com/moneymind-agent/agentpurse), Copyright (c) 2026 Moneymind | See below                                    | MIT                |

The hold-and-veto idea draws on AgentPurse. The two lines in `pay` that split an amount into "paid now" and "held" match its code; its license is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

`scripts/agent-pay.ts` follows the node-viem example and the encrypt/decrypt guide in Zama's SDK repository (v3.10.0).
