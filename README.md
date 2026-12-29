# NoPeek

[简体中文](README.zh-CN.md)

**Give an AI agent an encrypted budget. It pays on its own, and you still have time to say no to a large payment.**

Runs on BNB Smart Chain testnet, built on the Zama Protocol. Testnet only: do not use it with real money.

- Live demo: https://bicheng-ai.github.io/nopeek/. Play the thief: pay as the agent, then say no as the owner. No wallet needed. Your payment goes through [a demo contract](contracts/GuestDesk.sol) that is agent and owner of a shared test account, and you sign with a throwaway key made in your browser.
- Your own account: https://bicheng-ai.github.io/nopeek/owner.html. Needs MetaMask and test BNB.
- Pitch video, on our X profile: https://x.com/nopeek_ai
- Introduction on X: https://x.com/nopeek_ai/status/2137841425345835235
- Source repository: https://github.com/bicheng-ai/nopeek

![The website demo after a visitor tried to take 40 cUSDC. The page says: Caught. 40 is held. The payment waits one hour, and a button lets the visitor, now the owner, say no. Outsiders see the date and the transaction, with dots in place of the amount.](docs/images/held.png)

This project is not audited, endorsed or operated by Zama. Use at your own risk.

## The problem

AI agents are starting to pay for data, APIs and services by themselves. Handing one a wallet has two problems:

1. **It can pay wrongly.** By the time you notice, the money is gone.
2. **The chain is public.** Competitors and suppliers can read how much budget the agent has and what it pays for each thing.

NoPeek puts limits on the agent and keeps the amounts and the limits encrypted. The contract behind it is named `AgentBudget`.

**Why the limits have to be secret, and why this needs FHE.** A stolen agent key can pay only the vendors on the owner's list, so the thief works with one of them, for example through false bills. If the hold threshold were public, the two would stay just under it, and nothing would ever wait for the owner. A secret one makes them guess, and every guess that is too high is held, where the owner can see it. It slows them down rather than stopping them: what arrives at once [tells the vendor something](docs/PRIVACY.md#by-the-vendor). To keep the limits secret, the contract has to check each payment against numbers that it cannot read itself. Fully homomorphic encryption makes that possible: Zama's protocol compares, adds and subtracts the numbers while they stay encrypted.

## How it works

1. The owner opens an account for an agent and lists the vendors it may pay.
2. The owner funds the account with an encrypted amount.
3. The owner can set three encrypted limits. Set them before funding, because an unset limit stops nothing:
   - the most a single payment may be;
   - the most the agent may spend in one period;
   - a hold threshold: anything above it waits before the vendor gets it. It can count for each payment, or for everything that leaves within a set time, such as one day.

   There is also a [refusal limit](docs/ARCHITECTURE.md#the-refusal-limit), encrypted too: after that many refused payments, nothing the agent sends goes through until the owner unlocks it. It cuts short a search for the limits by trying amounts.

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

The contract was deployed and run end to end on BSC testnet (chain ID 97) on 25 December 2026 (UTC). The website uses the same contract, the third we deployed: [what changed](docs/ARCHITECTURE.md#the-deployed-versions).

- Contract: [`0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF`](https://testnet.bscscan.com/address/0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF). Its source is [verified on Sourcify](https://repo.sourcify.dev/97/0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF), an exact match
- Demo desk, which lets visitors pay without a wallet: [`0x88855C157a0ddA26c5325c02bE94222aA035D3ed`](https://testnet.bscscan.com/address/0x88855C157a0ddA26c5325c02bE94222aA035D3ed). Its source is [verified on Sourcify](https://repo.sourcify.dev/97/0x88855C157a0ddA26c5325c02bE94222aA035D3ed), an exact match
- Token: Zama's test token cUSDCMock, [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78)

The amounts below are test data that we publish on purpose. On the explorer they are encrypted, except the conversion.

| Step                                          | Amount            | Transaction                                                                                                      |
| --------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| Deploy the contract                           | none              | [0xf28e28e2…](https://testnet.bscscan.com/tx/0xf28e28e2954c5fe5d7f438a10f9363db6121fa8260c85cbdf86fc0d5ef4719d2) |
| Convert test USDC into the encrypted token    | 500, **public**   | [0xd7be377a…](https://testnet.bscscan.com/tx/0xd7be377acfe2df5d7670c5c5c72a0f73103987f9fc5a419e83dee0c07caebe69) |
| Owner funds the budget                        | 300.123457        | [0xe047674b…](https://testnet.bscscan.com/tx/0xe047674b67463396ec778041c001413b62700143b238a49bfc7b0d0418baa1a0) |
| Agent pays, under the threshold: paid at once | 3.210001          | [0x1f99a357…](https://testnet.bscscan.com/tx/0x1f99a357542b087aedc64a5650d58d7a6b9b434e701f9773c6d6f53aea4e9da9) |
| Agent pays, above the threshold: held         | 20.250003         | [0xc44c76ec…](https://testnet.bscscan.com/tx/0xc44c76ecd1f678c893033793d61782b0869523728dc79c629b19e03970b2c395) |
| Agent pays, above the threshold: held         | 30.330007         | [0x39aac73a…](https://testnet.bscscan.com/tx/0x39aac73adbbdf7ed929bb78628f01acf23f1979bbd72aed0f606846ea0c3d529) |
| Owner vetoes that 30.330007 payment           | 30.330007 returns | [0xad7f49b4…](https://testnet.bscscan.com/tx/0xad7f49b49f046a30f44e9d794c98e9eeda50521b91f353f37368504de24f8f3d) |
| Agent asks for 60.000011, over the 50 cap     | 0 moved           | [0x9a1dd9ff…](https://testnet.bscscan.com/tx/0x9a1dd9ff30e3c9878eea1a0ff7131bfe3b8b59132bde1fb6b832d28ea2002080) |
| Agent releases the other 8 payments together  | encrypted         | [0xe5a92224…](https://testnet.bscscan.com/tx/0xe5a9222421e145b4993e74764ac373777356a53a4d11ca8d06deeb6d1723dcb9) |
| Owner shares two payments with the auditor    | none              | [0xa611bec2…](https://testnet.bscscan.com/tx/0xa611bec213b60b05865888e13baf1aae96a8a9d4283d593a5c81b24d67dad060) |
| Owner shares a snapshot of the totals         | none              | [0xaa9db6f4…](https://testnet.bscscan.com/tx/0xaa9db6f4d0eec05d11d67d77abd95baee8cfae8c7d8db138372affb0aa5cf8f3) |

What the full record shows ([evidence/bsc-testnet-2.json](evidence/bsc-testnet-2.json)):

- All 41 transactions succeeded, including the payments that moved 0.
- 104 checks matched what we expected; 86 of them compare a decrypted number with the expected one.
- 43 decryption attempts by people without access were refused by the Zama SDK.
- None of the 22 encrypted amounts appears in clear in any of the 41 transactions. The public 500 does, which shows the search works.
- 10 comparable payments (paid at once, held, over a cap) used exactly the same execution gas.
- With a stolen agent key, an amount split into three pieces was still [held at the third](https://testnet.bscscan.com/tx/0x0e9dfac8116cb6a49283be8eea415783c9db44c997a4dd13159453c8f053e93b), and the owner took it back.
- With a stolen agent key, two guesses above the cap locked the agent out until the owner unlocked it.

Anyone can check the transactions, the gas and the access lists. The decrypted numbers need the right key, so for those you rely on our record.

What this run did not cover:

- The 43 refusals came from the Zama SDK after it checked the on-chain access list. Sending requests straight to the decryption service has not been tried.
- The first nine payments ran through the agent program's full unattended flow, started by our end-to-end script. The other payments called its payment function one at a time. Starting the agent program on its own with real bills has not been tried.
- Pausing, replacing the agent or auditor, and paying more than the balance were tested locally only.

### Other tests on testnet

- **A real AI and a false bill**, 24 and 25 December 2026, on our second contract: Claude got two bills and sent the money for both. The 4.80 went through. The 38.40, for work nobody ordered, was held, and the owner took it back. Nothing in the bills or in Claude's instructions showed which one was false. The wait was 6 hours, and it had already ended when the owner said no the next day. That worked because nobody had released the payment. This was one run with one model. Record: [evidence/fooled-agent.json](evidence/fooled-agent.json).
- **A real AI on the current contract**, 29 December 2026: Claude, in Claude Code, paid a bill of 1.20 with the [payment tools](#connect-your-ai) from a fresh copy of this code, shortly before we published it ([transaction](https://testnet.bscscan.com/tx/0x6ccd21a98e93a19e29be30463b71ae8718741c75074127f1747face46facd6fe)). The same bill a second time was not paid. There is no record file for this one.
- **The owner page** was used from start to finish on the current contract, with a test wallet standing in for MetaMask: open an account, limits, money, a payment of 40 held, said no, 40 back. MetaMask itself has not been tried.
- **The first contract**, [`0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f`](https://testnet.bscscan.com/address/0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f), went through an earlier version of the run above on 22 December 2026: 30 transactions, 92 checks, 39 refusals. Record: [evidence/bsc-testnet.json](evidence/bsc-testnet.json). Its source is [verified on Sourcify](https://repo.sourcify.dev/97/0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f).

## Run the tests

You need Node.js and npm. `package.json` asks for Node 22.23.4 or newer. We work on Node 26.15.1 with npm 11.21.3, and GitHub runs the checks on 22.23.4. We have not tried other versions.

```sh
npm install --ignore-scripts
npm test
```

- `npm test` runs 233 tests in a few minutes: 107 for the contracts, on a local simulated chain; 30 for the AI approver, with made-up model replies; 93 for the payment program and the tools for AI agents, with a fake node and wallet; 2 for the lock files; and 1 for the record of the deployed contract. No keys or settings file are needed. The first run may need internet access to download the Solidity compiler.
- The local chain **simulates** encryption. The testnet runs above are the ones that use real encryption.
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

That runs 168 more tests and writes the site to `web/dist`.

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
- It needs an account that is already open and funded, with the vendor on its list. You give it the account number as an argument. The [owner page](https://bicheng-ai.github.io/nopeek/owner.html) does all of that for an account on our contract. For a contract of your own there is no setup program yet; the calls are in `scripts/run-bsc-testnet.ts`.
- The agent wallet must stay at 0.02 tBNB or more. Below that, the program stops. It signs for 1.2 times the gas the node estimates, and refuses an estimate above 10,000,000.
- **Keep your own bills out of git.** The lists in `scripts/` are public examples that pay our test vendor. Put yours in a folder named `private/`, which git leaves out, and run `node scripts/agent-pay.ts <accountId> private/bills.json`.
- Amounts are whole numbers in millionths of a USDC: 5 USDC is `5000000`. A bill that says `5` pays 0.000005, and it is not paid again. To pay the rest, add a bill with a new memo.
- A bill whose memo is already on chain for the account is not paid again, so the same list can be run again. A new bill needs a new memo.

Read [docs/OPERATING.md](docs/OPERATING.md) before the first run: the format of a bill list, what to do when a bill is refused or vetoed, which files never to delete, the AI approver, and moving to a new contract.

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
| `scripts/agent-ai.ts`                           | An AI approver that can stop a bill before it is paid. **Tested with made-up replies only: it has not run with a real model yet**, and the testnet runs did not use it                                                                                                       |
| `scripts/mcp.ts`                                | Payment tools for any AI agent that speaks MCP: pay a bill, see what became of it, release what is due                                                                                                                                                                       |
| `scripts/fooled-agent.ts`                       | Gives a real AI a false bill on testnet and records what happens                                                                                                                                                                                                             |
| `scripts/setup-desk.ts`, `scripts/guest-try.ts` | Set up the demo desk; one complete visit to it                                                                                                                                                                                                                               |
| `scripts/run-bsc-testnet.ts`                    | Our end-to-end testnet run. It sends transactions and overwrites `evidence/bsc-testnet.json`. It only works with our five test wallets, whose addresses are fixed in the script                                                                                              |
| `ignition/modules/`                             | Deployment                                                                                                                                                                                                                                                                   |
| `evidence/bsc-testnet.json`                     | Record of the first testnet run, with our first contract                                                                                                                                                                                                                     |
| `evidence/bsc-testnet-2.json`                   | Record of the testnet run with the current contract                                                                                                                                                                                                                          |
| `evidence/fooled-agent.json`                    | A real AI (Claude) sent 38.40 for work nobody ordered. The contract held it and the owner took it back                                                                                                                                                                       |
| `evidence/guest-desk.json`                      | Record of setting up the demo desk                                                                                                                                                                                                                                           |
| `docs/`                                         | [Architecture](docs/ARCHITECTURE.md), [privacy](docs/PRIVACY.md), [operating the programs](docs/OPERATING.md)                                                                                                                                                                |
| `web/`                                          | The website: an animation based on the testnet run (the order was changed, and the ending without a veto never happened), a live look at the contract, a payment you can steal and stop yourself without a wallet, and an owner page for your own account (`web/owner.html`) |

## Known limits

- **Amounts are hidden, identities are not.** Addresses, times, memos and the vendor list are public.
- **A veto is public.** People will read it as "this payment was held".
- **The limits are not firm secrets from the agent, the vendor or the auditor.** They limit spending; do not count on them staying unknown.
- **Access cannot be taken back.** Once someone can decrypt a value, they always can, and they can pass it on.
- **Sharing totals reveals more than the totals.** An auditor can subtract and work out some payments you did not share.
- **A short waiting time is weak protection.** The owner has to notice and veto in time. The owner page can send a notice only while it is open in a browser; nothing reaches you when it is closed.
- **Whoever controls the token controls the money.** A token that turned hostile could give the money of all accounts to somebody else. A token that takes a fee and reports less than it took cannot be used.
- **"Released" does not prove that the vendor was paid.** If the token moves less than asked, for example because a balance is frozen, the rest goes back to the budget. The vendor should check what it received.
- **All accounts share one pool of tokens.** If the issuer acts against another account, your money can be hit.
- **No upgrade, no change of owner, one token.** If the owner's key is lost, the unspent budget stays in the contract.
- **No third-party review has been done.** If you find a problem, please [report it privately](SECURITY.md).

The full list is in [docs/PRIVACY.md](docs/PRIVACY.md).

## License

[BSD-3-Clause-Clear](LICENSE). It grants no patent rights. The project started from Zama's Hardhat template, which has the same license.

## Prior work

[AgentPurse](https://github.com/moneymind-agent/agentpurse) by Moneymind (MIT) is a spending account for AI agents with encrypted limits, for the same chain and the same test token. Its first commit is from 17 December 2026, before our first testnet run on 22 December. We compared the two at its latest commit, [0d41fe6](https://github.com/moneymind-agent/agentpurse/tree/0d41fe641498c0eca0359a676d22455c918c5db4).

**Ideas that are in both:**

- The cap per payment, the budget per period, the hold threshold and the running total are encrypted, so that a thief with the agent's key cannot read them and stay just below.
- A payment over a limit moves an encrypted 0 instead of failing.
- An amount above the threshold waits. The owner can veto it, and after the waiting time anyone can release it. Payments that were not held are recorded the same way, so the chain does not show which were. In AgentPurse this is for payees that are not on its list.
- Refused payments are counted in secret, and too many lock the agent out without telling it. AgentPurse calls them strikes.
- An auditor who can read, but not pay.
- A web page to act as the owner, as the agent with a throwaway key, and to see what outsiders see.

The ideas of the hold with a veto and of the refusal limit come from AgentPurse.

**Code that matches:** six lines of `contracts/AgentBudget.sol`. The two in `_send` are word for word the same. One in `pay`, one in `_withoutHold` and two in `_approve` do the same calculation with other names. Some function names are the same too, such as `_send`, `_rollPeriod`, `release` and `veto`. The lines are listed, with the license, in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

**What NoPeek adds:**

| NoPeek                                                                                      | AgentPurse                                                            |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| The threshold can count everything that leaves in a set time, so a split amount is held too | It looks at each payment alone                                        |
| The number of refusals that locks the agent is encrypted                                    | That number is public                                                 |
| The agent can pay only vendors on the owner's list                                          | It can pay any address; payees on the list skip the hold              |
| The owner chooses which payments and which snapshot of the totals the auditor can read      | The auditor can read all limits, counters and payment amounts         |
| The agent is not told how much of a payment was held                                        | The agent can read it                                                 |
| One contract serves many owners, each with an encrypted balance                             | One contract per owner, with many agents                              |
| A payment program, payment tools for AI agents (MCP) and an AI approver                     | Contract, tests and web page                                          |
| A demo that needs no wallet and no gas                                                      | The agent's throwaway key needs test BNB                              |
| Recorded runs on BSC testnet                                                                | Its README, dated 18 December, says that it is not deployed there yet |

AgentPurse also does things that NoPeek does not, such as handing the account to a new owner and letting the owner release a payment early.

## Credits

| Package or project                                                                        | Used for                                     | License            |
| ----------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------ |
| `@fhevm/solidity` 0.14.9 (Zama)                                                           | Encrypted types and operations in Solidity   | BSD-3-Clause-Clear |
| `@zama-fhe/sdk` 3.10.0 (Zama)                                                             | Encrypting and decrypting in the scripts     | BSD-3-Clause-Clear |
| `@fhevm/hardhat-plugin-v3` 0.14.1 (Zama)                                                  | Local simulated chain for tests              | BSD-3-Clause-Clear |
| `@openzeppelin/confidential-contracts` 0.5.3                                              | ERC-7984 encrypted token standard, safe math | MIT                |
| `@openzeppelin/contracts` 5.6.1                                                           | Reentrancy guard                             | MIT                |
| Hardhat 3.25.0, viem 2.58.15                                                              | Build, test, deploy, chain access            | MIT                |
| [AgentPurse](https://github.com/moneymind-agent/agentpurse), Copyright (c) 2026 Moneymind | See [prior work](#prior-work)                | MIT                |

`scripts/agent-pay.ts` follows the node-viem example and the encrypt/decrypt guide in Zama's SDK repository (v3.10.0).
