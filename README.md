# NoPeek

[简体中文](README.zh-CN.md)

**Give an AI agent an encrypted budget. It pays on its own, and you still have time to say no to a large payment.**

Runs on BNB Smart Chain testnet, built on the Zama Protocol. Testnet only: do not use it with real money.

- Live demo: https://bicheng-ai.github.io/nopeek/
- Source repository: https://github.com/bicheng-ai/nopeek

## The problem

AI agents are starting to pay for data, APIs and services by themselves. Handing one a wallet has two problems:

1. **It can pay wrongly.** By the time you notice, the money is gone.
2. **The chain is public.** Competitors and suppliers can read how much budget the agent has and what it pays for each thing.

NoPeek puts limits on the agent and keeps the amounts and the limits encrypted. The contract behind it is named `AgentBudget`.

## How it works

1. The owner opens an account for an agent and lists the vendors it may pay.
2. The owner funds the account with an encrypted amount.
3. The owner can set three encrypted limits:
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

| Data                                                   | Owner  | Agent                      | Vendor                | Auditor              | Everyone else |
| ------------------------------------------------------ | ------ | -------------------------- | --------------------- | -------------------- | ------------- |
| Balance, total spent                                   | Yes    | Yes                        | No                    | Shared snapshot only | No            |
| Payment amounts                                        | Yes    | Those made while in charge | Only what it receives | Shared payments only | No            |
| The three limits                                       | Yes    | Not directly (see below)   | Not directly          | No                   | No            |
| Which payments were held, and how much                 | Yes    | Not directly (see below)   | For its own payments  | No                   | No            |
| Who pays whom, when, memos, vendor list, veto, release | Public | Public                     | Public                | Public               | Public        |
| Amounts converted into or out of the encrypted token   | Public | Public                     | Public                | Public               | Public        |

"No" and "not directly" mean the person cannot decrypt the value. Some values can still be **worked out**: an agent can find the caps by trying amounts, and a vendor can narrow down the hold threshold from what it receives. [docs/PRIVACY.md](docs/PRIVACY.md) lists every case we know of.

## Testnet evidence

The contract was deployed and run end to end on BSC testnet (chain ID 97) on 22 December 2026 (UTC).

- Contract: [`0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f`](https://testnet.bscscan.com/address/0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f) (source not yet verified on the explorer)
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
- Both scripts had small edits after the run and have not been run on testnet again.
- Pausing, replacing the agent or auditor, and paying more than the balance were tested locally only.

## Run the tests

You need Node.js and npm. We ran everything on Node 26.15.1 with npm 11.21.3. `package.json` asks for Node 22.23.4 or newer; we have not tried other versions.

```sh
npm install --ignore-scripts
npm test
```

- `npm test` runs 83 tests in one to five minutes: 61 for the contract, on a local simulated chain, and 22 for the AI approver, with made-up model replies. No keys or settings file are needed. The first run may need internet access to download the Solidity compiler.
- The local chain **simulates** encryption. The testnet run above is the one that uses real encryption.
- We tried both commands in a fresh copy of this repository: the install works and all 83 tests pass.
- `npm install` lists 13 high-severity warnings. They come from the Hardhat development tools. The website has none.

The website has its own folder:

```sh
cd web
npm install --ignore-scripts
npm test
npm run build
```

That runs 31 more tests and writes the site to `web/dist`.

Other commands we ran:

```sh
npm run build:ts                                # type check
npx hardhat test --build-profile production     # same 83 tests, compiled with the optimizer as on testnet
```

Deploying, or running the agent program, needs your own RPC address and new test-only keys: the owner's key to deploy, the agent's key to pay. Both wallets need test BNB for gas. The variable names are in `hardhat.config.ts` and `scripts/agent-pay.ts`. Before you run the agent program:

- It needs an account that is already open and funded, with the vendor on its list. You give it the account number as an argument. There is no ready-made setup script for your own wallets yet; the calls are in `scripts/run-bsc-testnet.ts`.
- The agent wallet must stay at 0.02 tBNB or more. Below that, the program stops.
- The bills in `scripts/bills.json` pay our test vendor. Replace the address with your own vendor's.
- It reads the deployment record in `ignition/deployments/`. `.gitignore` leaves that folder out, so a fresh copy has to deploy its own contract first. `npm run clean` deletes the folder.
- Every run pays the whole bill list again.

## Project layout

| Path                         | What it is                                                                                                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/AgentBudget.sol`  | The contract                                                                                                                                                          |
| `contracts/mocks/`           | Test tokens, for local tests only                                                                                                                                     |
| `test/AgentBudget.ts`        | 61 local contract tests, including tests that pin down known limits                                                                                                   |
| `scripts/agent-pay.ts`       | The agent's payment program                                                                                                                                           |
| `scripts/agent-ai.ts`        | An AI approver that decides which bills to pay. **Tested with made-up replies only: it has not run with a real model yet**, and the testnet run did not use it        |
| `scripts/run-bsc-testnet.ts` | Our end-to-end testnet run. It sends transactions and overwrites the evidence file. It only works with our five test wallets, whose addresses are fixed in the script |
| `ignition/modules/`          | Deployment                                                                                                                                                            |
| `evidence/bsc-testnet.json`  | Record of the testnet run                                                                                                                                             |
| `docs/`                      | [Architecture](docs/ARCHITECTURE.md), [privacy](docs/PRIVACY.md)                                                                                                      |
| `web/`                       | The website: replays the recorded testnet run and reads the live contract. No wallet needed                                                                           |

## Known limits

- **Amounts are hidden, identities are not.** Addresses, times, memos and the vendor list are public.
- **A veto is public.** People will read it as "this payment was held".
- **The limits are not firm secrets from the agent or the vendor.** They limit spending; do not count on them staying unknown.
- **Access cannot be taken back.** Once someone can decrypt a value, they always can, and they can pass it on.
- **Sharing totals reveals more than the totals.** An auditor can subtract and work out some payments you did not share.
- **A short waiting time is weak protection.** The owner has to notice and veto in time.
- **Some tokens would break it.** If the token issuer can freeze balances, a release can lose held money. This must be fixed before any mainnet token is used.
- **No upgrade, no change of owner, one token.** If the owner's key is lost, the unspent budget stays in the contract.
- **No third-party review has been done.**

The full list is in [docs/PRIVACY.md](docs/PRIVACY.md).

## License

[BSD-3-Clause-Clear](LICENSE). It grants no patent rights. The project started from Zama's Hardhat template, which has the same license. The deployed contract was compiled with an MIT line at the top of the file; that line is the only difference from the source here.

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
