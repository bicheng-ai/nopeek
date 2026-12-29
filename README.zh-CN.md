# NoPeek

[English](README.md)

**给 AI 代理一笔加密预算。它自己付款，遇到大额，你来得及说不。**

运行在 BNB Smart Chain 测试网，基于 Zama Protocol。目前只在测试网，请不要用真钱。

- 展示网站：https://bicheng-ai.github.io/nopeek/ 。你来当小偷：先以代理的身份付一笔，再当主人说不。不用钱包。你的付款会经过[一份展示用的合约](contracts/GuestDesk.sol)，它同时是一个共用测试账户的代理和主人；你用来签名的，是浏览器当场生成的一次性密钥。
- 开自己的账户：https://bicheng-ai.github.io/nopeek/owner.html 。需要 MetaMask 和测试 BNB。
- 推介影片，在我们的 X 主页：https://x.com/nopeek_ai
- X 上的介绍：https://x.com/nopeek_ai/status/2137841425345835235
- 代码仓库：https://github.com/bicheng-ai/nopeek

![展示网站，访客刚想拿走 40 cUSDC。画面写着：Caught. 40 is held.（被抓到，40 已扣住）。这笔付款会等一小时，访客换当主人，可以按按钮说不。外人只看得到日期和交易，金额的位置是圆点。](docs/images/held.png)

本项目未经 Zama 审计、背书，也不由 Zama 运营。使用风险自负。（This project is not audited, endorsed or operated by Zama. Use at your own risk.）

## 解决什么问题

AI 代理开始自己花钱买数据、API 和服务。把钱包交给它，有两个麻烦：

1. **它可能付错。** 等你发现，钱已经出去了。
2. **链上是公开的。** 同行和供应商都能看到它有多少预算、每样东西付多少。

NoPeek 给代理设限额，同时让金额和限额保持加密。背后的合约名叫 `AgentBudget`。

**为什么限额要保密，为什么要用全同态加密。** 偷来的代理密钥只能付给主人名单上的收款方，所以小偷要和其中一个联手，例如靠假账单。扣住门槛如果公开，他们每笔都压在门槛以下，就没有一笔会停下来等主人。门槛保密，他们只能猜，每次猜得太高，那一笔就被扣住，主人看得到。这是拖慢他们，不是完全挡住：哪些钱立刻到账，[会让收款方看出一些线索](docs/PRIVACY.md#by-the-vendor)（英文）。限额要保密，合约就必须拿每笔付款去比对它自己也读不到的数字。全同态加密做得到：Zama 的协议能在加密状态下比较、相加、相减。

## 怎么运作

1. 主人为代理开一个账户，列出它可以付款的收款方。
2. 主人用加密金额拨预算。
3. 主人可以设三道加密限额。先设好再拨款，没设的限额什么也挡不住：
   - 单笔最多付多少；
   - 一期之内总共最多付多少；
   - 扣住门槛：超过它的付款先等一段时间，收款方才拿得到。可以每笔单独算，也可以把一段时间内（例如一天）出去的钱加起来算。

   另外还有一道同样加密的[拒绝次数上限](docs/ARCHITECTURE.md#the-refusal-limit)（英文）：被拒的付款到了这个次数，代理再付什么都不会通过，要主人解锁。它让人没办法一直试金额来找出限额。

4. 代理付款。合约不用解密，就能拿加密金额和加密的余额、限额比较。
   - **超过余额、单笔上限或每期上限：** 交易照样成功，但实际转出 0。如果让交易失败，就等于告诉外人这笔超过了余额或限额。
   - **没超过扣住门槛：** 收款方立刻收到。
   - **超过扣住门槛：** 钱离开预算，先留在合约里等待。
5. 等待期间主人可以否决，钱回到预算。时间到了，任何人都能放行给收款方。在有人放行之前，主人仍然可以否决。
6. 主人可以让审计方看指定的几笔付款，或当下总额的快照。审计方一开始什么都看不到。

细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)（英文），包括[上主网前要做什么](docs/ARCHITECTURE.md#extending-it-and-what-mainnet-needs)。

## 谁看得到什么

| 数据                                         | 主人 | 代理               | 收款方                                           | 审计方           | 其他人 |
| -------------------------------------------- | ---- | ------------------ | ------------------------------------------------ | ---------------- | ------ |
| 余额、已花总额                               | 能   | 能                 | 不能直接看                                       | 只有分享的快照   | 不能   |
| 每笔付款金额                                 | 能   | 自己任内的         | 只有自己实际收到的                               | 只有分享的那几笔 | 不能   |
| 三道限额                                     | 能   | 不能直接看（见下） | 不能直接看                                       | 不能直接看       | 不能   |
| 哪几笔被扣住、扣住多少                       | 能   | 不能直接看（见下） | 只能从收款看出：放行后才知道金额，被否决的看不到 | 不能直接看       | 不能   |
| 谁付给谁、时间、备注、收款方名单、否决、放行 | 公开 | 公开               | 公开                                             | 公开             | 公开   |
| 换入或换出加密代币的金额                     | 公开 | 公开               | 公开                                             | 公开             | 公开   |

“不能”和“不能直接看”是指解不开密文。有些数字仍然**推算得出来**：

- 代理可以用不同金额试出上限。
- 收款方可以从自己的收款缩小扣住门槛的范围，也可以自己挑账单金额，缩小上限和余额的范围。
- 审计方如果拿到一笔否决前后的两张总额快照，就可能算出扣住的金额。
- 收款方如果每次收款后都马上换回普通 USDC，所有人都能看到它收了多少。

表里没列的两方：

- **能控制代币的人。** 代币的拥有者可以让某个人看到所有经过代币的金额，包括过去的，并由此推算余额。我们在 2026 年 12 月 24 日查看时，还没有人拿到这种权限。能升级代币的人也做得到，还能拿走所有账户的钱。测试网这个代币是可以升级的。
- **AI 模型供应商**：如果使用 AI 审批程序，它看得到送去问的账单和对应采购的明文。

我们知道的情况都列在 [docs/PRIVACY.md](docs/PRIVACY.md)（英文）。

## 测试网证据

合约已部署在 BSC 测试网（链 ID 97），并在 2026 年 12 月 25 日（UTC）从头到尾跑过一次。网站用的是同一份合约，也是我们部署的第三版：[改了什么](docs/ARCHITECTURE.md#the-deployed-versions)（英文）。

- 合约：[`0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF`](https://testnet.bscscan.com/address/0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF)。源代码[已在 Sourcify 上公开验证](https://repo.sourcify.dev/97/0xa7f25D29F9293d85bf9deCe793C8D02dFf8473bF)，完全一致
- 体验柜台，让访客不用钱包就能付款：[`0x88855C157a0ddA26c5325c02bE94222aA035D3ed`](https://testnet.bscscan.com/address/0x88855C157a0ddA26c5325c02bE94222aA035D3ed)。源代码[已在 Sourcify 上公开验证](https://repo.sourcify.dev/97/0x88855C157a0ddA26c5325c02bE94222aA035D3ed)，完全一致
- 代币：Zama 的测试代币 cUSDCMock，[`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78)

下面的金额是我们特意公开的测试数据。在区块浏览器上，除了换入那一笔，金额都是加密的。

| 步骤                                | 金额             | 交易                                                                                                             |
| ----------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| 部署合约                            | 无               | [0xf28e28e2…](https://testnet.bscscan.com/tx/0xf28e28e2954c5fe5d7f438a10f9363db6121fa8260c85cbdf86fc0d5ef4719d2) |
| 把测试 USDC 换成加密代币            | 500，**公开**    | [0xd7be377a…](https://testnet.bscscan.com/tx/0xd7be377acfe2df5d7670c5c5c72a0f73103987f9fc5a419e83dee0c07caebe69) |
| 主人拨预算                          | 300.123457       | [0xe047674b…](https://testnet.bscscan.com/tx/0xe047674b67463396ec778041c001413b62700143b238a49bfc7b0d0418baa1a0) |
| 代理付款，没超过门槛：立刻到账      | 3.210001         | [0x1f99a357…](https://testnet.bscscan.com/tx/0x1f99a357542b087aedc64a5650d58d7a6b9b434e701f9773c6d6f53aea4e9da9) |
| 代理付款，超过门槛：先扣住          | 20.250003        | [0xc44c76ec…](https://testnet.bscscan.com/tx/0xc44c76ecd1f678c893033793d61782b0869523728dc79c629b19e03970b2c395) |
| 代理付款，超过门槛：先扣住          | 30.330007        | [0x39aac73a…](https://testnet.bscscan.com/tx/0x39aac73adbbdf7ed929bb78628f01acf23f1979bbd72aed0f606846ea0c3d529) |
| 主人否决这笔 30.330007              | 30.330007 回预算 | [0xad7f49b4…](https://testnet.bscscan.com/tx/0xad7f49b49f046a30f44e9d794c98e9eeda50521b91f353f37368504de24f8f3d) |
| 代理想付 60.000011，超过单笔上限 50 | 实际转出 0       | [0x9a1dd9ff…](https://testnet.bscscan.com/tx/0x9a1dd9ff30e3c9878eea1a0ff7131bfe3b8b59132bde1fb6b832d28ea2002080) |
| 代理一次放行其余 8 笔               | 加密             | [0xe5a92224…](https://testnet.bscscan.com/tx/0xe5a9222421e145b4993e74764ac373777356a53a4d11ca8d06deeb6d1723dcb9) |
| 主人把两笔付款分享给审计方          | 无               | [0xa611bec2…](https://testnet.bscscan.com/tx/0xa611bec213b60b05865888e13baf1aae96a8a9d4283d593a5c81b24d67dad060) |
| 主人分享总额快照                    | 无               | [0xaa9db6f4…](https://testnet.bscscan.com/tx/0xaa9db6f4d0eec05d11d67d77abd95baee8cfae8c7d8db138372affb0aa5cf8f3) |

完整记录（[evidence/bsc-testnet-2.json](evidence/bsc-testnet-2.json)）显示：

- 41 笔交易全部成功，包括实际转出 0 的付款。
- 104 项检查都符合预期，其中 86 项是把解密出来的数字和预期数字比对。
- 没有权限的人尝试解密 43 次，全部被 Zama SDK 拒绝。
- 22 个加密金额，在 41 笔交易里都找不到明文。公开的 500 找得到，说明这个查找方法有效。
- 10 笔可以互相比较的付款（立刻到账、被扣住、超过上限），执行所用的 gas 完全相同。
- 用偷来的代理密钥把一笔钱拆成三笔，[第三笔照样被扣住](https://testnet.bscscan.com/tx/0x0e9dfac8116cb6a49283be8eea415783c9db44c997a4dd13159453c8f053e93b)，主人拿了回来。
- 用偷来的代理密钥猜上限，猜错两次就被锁住，要主人解锁。

交易、gas 和权限名单，任何人都能自己核对。解密出来的数字要有对应的密钥才看得到，这部分只能参考我们的记录。

这次没有覆盖的部分：

- 43 次拒绝，都是 Zama SDK 查过链上权限名单后挡下的。绕过 SDK 直接向解密服务发请求，还没试过。
- 前 9 笔付款跑的是代理程序的完整无人值守流程，由我们的全程测试脚本启动。其余的是逐笔调用它的付款函数。单独启动代理程序去付真实账单，还没试过。
- 暂停、更换代理或审计方、付款超过余额，只在本地测试过。

### 测试网上的其他测试

- **真的 AI 遇到假账单**，2026 年 12 月 24 日到 25 日，用的是第二版合约：Claude 收到两张账单，两张的钱都送出去了。4.80 到账。38.40 那张没人订过，被扣住，主人拿了回来。账单和给 Claude 的指示里，都没有任何内容能看出哪一张是假的。等待时间是 6 小时，主人第二天说不的时候，时间其实已经过了；还拿得回来，是因为没有人放行那笔付款。这只是一个模型的一次测试。记录：[evidence/fooled-agent.json](evidence/fooled-agent.json)。
- **真的 AI 用现在的合约付款**，2026 年 12 月 29 日：用一份全新的代码副本（当时还没公开发布），把[付款工具](#接上你的-ai)接到 Claude Code，Claude 付了一张 1.20 的账单（[交易](https://testnet.bscscan.com/tx/0x6ccd21a98e93a19e29be30463b71ae8718741c75074127f1747face46facd6fe)）。同一张账单再来一次，没有付。这一次没有记录文件。
- **主人页面**在现在的合约上从头到尾用过一次，用测试钱包代替 MetaMask：开账户、设限额、给钱、40 被扣住、说不、40 回来。MetaMask 本身还没试过。
- **第一版合约** [`0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f`](https://testnet.bscscan.com/address/0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f) 在 2026 年 12 月 22 日跑过上面流程的早期版本：30 笔交易、92 项检查、39 次拒绝。记录：[evidence/bsc-testnet.json](evidence/bsc-testnet.json)。源代码[已在 Sourcify 上公开验证](https://repo.sourcify.dev/97/0x4B6b8400a4E03Dc897790aEc32eE38501B53b14f)。

## 运行测试

需要 Node.js 和 npm。`package.json` 要求 Node 22.23.4 或更新。我们平时用 Node 26.15.1 和 npm 11.21.3，GitHub 上的检查用 22.23.4，其他版本还没试过。

```sh
npm install --ignore-scripts
npm test
```

- `npm test` 跑 233 项测试，需要几分钟：107 项测合约，在本地模拟链上跑；30 项测 AI 审批程序，用的是假的模型回复；93 项测付款程序和给 AI 代理用的工具，用的是假节点和假钱包；2 项测锁定文件；1 项测部署记录。不需要密钥，也不需要配置文件。第一次运行可能要联网下载 Solidity 编译器。
- 本地链只是**模拟**加密。真正的加密，看上面的测试网记录。
- 在一份全新的副本里试过安装，成功。在一份还没编译过的副本里，测试也全部通过。
- `npm install` 会列出 13 个高风险提示，都来自 Hardhat 开发工具。网站没有。不要照 npm 的提示执行 `npm audit fix --force`：它会把 Hardhat 3 换成第 2 版，和这个项目不兼容。
- **要试别人的 pull request，请用没有 `.env` 的全新副本**，最好在另一台电脑或虚拟机上。安装和测试都会运行对方的代码。

网站在自己的文件夹里：

```sh
cd web
npm install --ignore-scripts
npm test
npm run build
```

这会再跑 168 项测试，并把网站输出到 `web/dist`。

另外跑过的命令：

```sh
npm run build:ts                                # 先编译合约，再做类型检查
npx hardhat test --build-profile production     # 同样 233 项测试，和测试网一样开启编译优化
```

每次 push 和 pull request，GitHub 都设置为自动跑这些检查和代码规范检查（[ci.yml](.github/workflows/ci.yml)）。

### 接上你的 AI

给 Claude 和其他支持 MCP 的应用。AI 会多三个工具：付账单、查结果、放行到期的付款。

1. 给 AI 准备一个全新的测试专用钱包，里面放约 0.05 测试 BNB：低于 0.02 就不付款。你自己的钱包也要有测试 BNB。[水龙头](https://www.bnbchain.org/en/testnet-faucet)免费，但要看到申请的钱包里有 0.002 个真的 BNB，所以用有真 BNB 的钱包去领，再把测试 BNB 转过来。在[主人页面](https://bicheng-ai.github.io/nopeek/owner.html?lang=zh)替 AI 开一个账户，加上收款方、限额和测试币。
2. 下载代码。需要 Git 和 Node.js 22.23.4 或更新的版本（自带 npm）：

   ```sh
   git clone https://github.com/bicheng-ai/nopeek
   cd nopeek
   npm install --ignore-scripts
   ```

3. 在这个文件夹里新建一个名为 `agent.env` 的文件，写下面两行。私钥是 AI 那个钱包的，**绝不能是主人的**。前面要写上 `0x`，MetaMask 显示的私钥不带它。Windows 上要确认文件没有被存成 `agent.env.txt`：

   ```
   BSC_TESTNET_RPC_URL=https://bsc-testnet-dataseed.bnbchain.org
   AGENT_PRIVATE_KEY=0x…
   ```

4. 在主人页面打开“接上你的 AI”，把那段文字复制到你的应用的 MCP 设置里。两处 `<folder>` 都换成这个文件夹的完整路径，Windows 上用 `/`，不要用 `\`。Claude 桌面应用的位置是 Settings、Developer、Edit Config。如果那个文件里已经有 `mcpServers`，只把 `nopeek` 那一项加进去。
5. 完全退出应用再打开。如果 `nopeek` 连不上，原因写在 `mcp-server-nopeek.log` 里（Windows：`%APPDATA%\Claude\logs`，Mac：`~/Library/Logs/Claude`）。然后给 AI 一张账单，要有编号、金额，以及名单上收款方的地址。如果它说金额还读不到，让它过一分钟再问一次。一直读不到，就检查电脑的时间：时钟快了几秒，解密服务就会拒绝请求。

### 运行代理程序

部署合约或运行代理程序，需要你自己的 RPC 地址和全新的测试专用密钥：部署用主人的，付款用代理的。两个钱包都要有测试 BNB 付 gas。把 `BSC_TESTNET_RPC_URL`、`OWNER_PRIVATE_KEY` 写进名为 `.env` 的文件，再用 `npm run deploy:bscTestnet` 部署。

运行之前请注意：

- **主人的密钥不要放在代理碰得到的地方。** 代理拿不到这把密钥，限额和否决才保护得了你。最好用另一台电脑，它的 `.env` 里只写 `BSC_TESTNET_RPC_URL` 和 `AGENT_PRIVATE_KEY`。如果在同一台电脑，就把这两项写进 `agent.env`，启动前先设 `DOTENV_CONFIG_PATH=agent.env`；这样程序里没有主人的密钥，但防不了能读到你文件的人。程序一发现 `OWNER_PRIVATE_KEY`，或代理钱包就是账户的主人，就会停下。
- 要先有一个已经开好、拨了预算的账户，收款方也要在名单上。运行时把账户编号当作参数传进去。在我们的合约上开账户，这些都可以在[主人页面](https://bicheng-ai.github.io/nopeek/owner.html?lang=zh)完成。你自己部署的合约目前没有现成的设置程序，要调用哪些函数可以看 `scripts/run-bsc-testnet.ts`。
- 代理钱包要一直保持在 0.02 tBNB 或以上，低于这个数程序就会停止。程序按节点估计的 gas 乘 1.2 签名，估计超过 10,000,000 就拒绝。
- **不要把自己的账单提交到 git。** `scripts/` 里的清单是公开的示例，付给我们的测试收款方。你自己的请放进名为 `private/` 的文件夹（git 会排除它），再运行 `node scripts/agent-pay.ts <accountId> private/bills.json`。
- 金额是整数，单位是百万分之一 USDC：5 USDC 要写成 `5000000`。写成 `5` 只会付 0.000005，而且之后不会补付；差额要用新备注另开一张账单。
- 备注已经在这个账户链上的账单不会再付，所以同一份清单可以重跑。新账单要用新备注。

第一次运行之前，请先读 [docs/OPERATING.zh-CN.md](docs/OPERATING.zh-CN.md)：账单清单的格式、账单被拒或被否决时怎么办、哪些文件绝不能删、AI 审批程序，以及怎么换到新合约。

## 项目结构

| 路径                                            | 内容                                                                                                                                                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/GuestDesk.sol`                       | 让网站访客不用钱包，从共用的测试账户付款                                                                                                                               |
| `contracts/AgentBudget.sol`                     | 合约                                                                                                                                                                   |
| `contracts/mocks/`                              | 测试代币，只用于本地测试                                                                                                                                               |
| `test/AgentBudget.ts`                           | 79 项本地测试，包括专门记录已知限制的测试                                                                                                                              |
| `test/GuestDesk.ts`                             | 19 项本地测试：体验柜台                                                                                                                                                |
| `test/access-rules.ts`                          | 9 项本地测试：谁能解密什么                                                                                                                                             |
| `test/ai-approver.ts`、`test/agent-pay.ts`      | 30 项测 AI 审批程序，93 项测付款程序和给 AI 代理用的工具                                                                                                               |
| `test/lockfiles.ts`                             | 2 项测试：每个软件包都来自 npm 官方，而且名字没有被调包                                                                                                                |
| `test/deployment.ts`                            | 1 项测试：仓库里有网站所用合约的地址和接口                                                                                                                             |
| `scripts/agent-pay.ts`                          | 代理的付款程序                                                                                                                                                         |
| `scripts/agent-ai.ts`                           | AI 审批程序，付款前能把账单拦下来。**只用假的回复测过，还没有用真的模型跑过**，测试网的几次运行也没有用到它                                                            |
| `scripts/mcp.ts`                                | 给任何支持 MCP 的 AI 代理用的付款工具：付账单、查结果、放行到期的付款                                                                                                  |
| `scripts/fooled-agent.ts`                       | 在测试网把一张假账单交给真的 AI，记录结果                                                                                                                              |
| `scripts/setup-desk.ts`、`scripts/guest-try.ts` | 搭建体验柜台；完整体验一次                                                                                                                                             |
| `scripts/run-bsc-testnet.ts`                    | 我们的测试网全程脚本。它会发送交易，并覆盖 `evidence/bsc-testnet.json`。脚本写死了我们五个测试钱包的地址，只能搭配它们使用                                             |
| `ignition/modules/`                             | 部署                                                                                                                                                                   |
| `evidence/bsc-testnet.json`                     | 第一次测试网运行记录，用的是第一版合约                                                                                                                                 |
| `evidence/bsc-testnet-2.json`                   | 现在的合约的测试网运行记录                                                                                                                                             |
| `evidence/fooled-agent.json`                    | 真的 AI（Claude）为没人订过的东西付了 38.40。合约扣住了，主人拿了回来                                                                                                  |
| `evidence/guest-desk.json`                      | 搭建体验柜台的记录                                                                                                                                                     |
| `docs/`                                         | [架构](docs/ARCHITECTURE.md)、[隐私](docs/PRIVACY.md)（英文）、[操作说明](docs/OPERATING.zh-CN.md)                                                                     |
| `web/`                                          | 展示网站：根据测试网记录改编的动画（顺序调整过，没有否决的那个结局没发生过），能实时读取链上合约，能不用钱包亲手偷一笔再拦下来，还有给主人用的页面（`web/owner.html`） |

## 已知限制

- **隐藏的是金额，不是身份。** 地址、时间、备注和收款方名单都是公开的。
- **否决是公开的。** 别人会把它理解成“这笔被扣住过”。
- **对代理、收款方和审计方来说，限额不是可靠的秘密。** 它们的作用是限制花费，不要指望对方一直不知道。
- **权限给出去就收不回。** 能解开某个数字的人会一直解得开，也能转给别人。
- **分享总额，透露的不只是总额。** 审计方用减法就能算出一些你没分享的付款。
- **等待时间太短，保护就很弱。** 主人要来得及发现并否决。主人页面只有在浏览器里开着的时候才能通知你，关掉就收不到。
- **谁控制代币，谁就控制钱。** 代币一旦变成恶意的，可以把所有账户的钱交给别人。转账时抽手续费、又少报金额的代币不能用。
- **“已放行”不能证明收款方收到了钱。** 如果代币实际转出的比要求的少，例如余额被冻结，剩下的会回到预算。收款方应该核对自己实际收到多少。
- **所有账户共用一个资金池。** 代币发行方对别的账户采取行动，可能影响到你的钱。
- **不能升级、不能换主人、只支持一种代币。** 主人的密钥丢了，没花完的预算就留在合约里。
- **还没有第三方审查。** 发现问题，请[私下告诉我们](SECURITY.md)（英文）。

完整清单见 [docs/PRIVACY.md](docs/PRIVACY.md)（英文）。

## 授权

[BSD-3-Clause-Clear](LICENSE)，不授予专利权。项目从 Zama 的 Hardhat 模板开始，模板用的是同一种授权。

## 先前的作品

[AgentPurse](https://github.com/moneymind-agent/agentpurse)（Moneymind 的项目，MIT）也是给 AI 代理用的付款账户，限额加密，用的是同一条链、同一种测试代币。它的第一次提交在 2026 年 12 月 17 日，早于我们 12 月 22 日的第一次测试网运行。我们拿它最新的提交 [0d41fe6](https://github.com/moneymind-agent/agentpurse/tree/0d41fe641498c0eca0359a676d22455c918c5db4) 来比较。

**两边都有的想法：**

- 单笔上限、每期预算、扣住门槛和累计花费都加密，偷到代理密钥的人读不到，没办法刚好压在限额以下。
- 超过限额的付款转出加密的 0，而不是失败。
- 超过门槛的金额先等待。主人可以否决，等待时间过后任何人都能放行。没被扣住的付款也用同样的方式记录，所以链上看不出哪几笔被扣住。在 AgentPurse，这只用于不在名单上的收款方。
- 被拒的付款会秘密计数，次数太多就锁住代理，而且不告诉它。AgentPurse 称之为 strikes。
- 有一个能看、不能付款的审计方。
- 一个网页，可以当主人，可以用一次性密钥当代理，也可以看外人看到什么。

先扣住、可否决的想法，以及拒绝次数上限的想法，都来自 AgentPurse。

**相同的代码：** `contracts/AgentBudget.sol` 里有六行。`_send` 的两行一字不差。`pay` 和 `_withoutHold` 各一行、`_approve` 两行，算法相同，名称不同。有些函数名称也一样，例如 `_send`、`_rollPeriod`、`release` 和 `veto`。逐行清单和授权全文在 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)（英文）。

**NoPeek 多做的：**

| NoPeek                                                   | AgentPurse                                           |
| -------------------------------------------------------- | ---------------------------------------------------- |
| 门槛可以把一段时间内出去的钱加起来算，拆成小笔也会被扣住 | 每笔付款单独看                                       |
| 被拒几次会锁住代理，这个次数是加密的                     | 这个次数是公开的                                     |
| 代理只能付给主人名单上的收款方                           | 可以付给任何地址；名单上的收款方不会被扣住           |
| 审计方能看哪几笔付款、哪一刻的总额快照，由主人挑选       | 审计方能看全部限额、计数和付款金额                   |
| 不告诉代理一笔付款被扣住多少                             | 代理读得到                                           |
| 一份合约服务很多主人，每个账户有自己的加密余额           | 一份合约一个主人，可以有很多代理                     |
| 付款程序、给 AI 代理用的付款工具（MCP）、AI 审批程序     | 合约、测试和网页                                     |
| 不用钱包、不用 gas 就能体验的展示                        | 代理的一次性密钥需要测试 BNB                         |
| 在 BSC 测试网上跑过，并留有记录                          | 它的 README（12 月 18 日的状态）说还没有部署到测试网 |

AgentPurse 也有 NoPeek 没有的功能，例如把账户交给新主人，以及让主人提前放行。

## 致谢

| 软件包或项目                                                                              | 用途                            | 授权               |
| ----------------------------------------------------------------------------------------- | ------------------------------- | ------------------ |
| `@fhevm/solidity` 0.14.9（Zama）                                                          | Solidity 里的加密类型和运算     | BSD-3-Clause-Clear |
| `@zama-fhe/sdk` 3.10.0（Zama）                                                            | 脚本里的加密和解密              | BSD-3-Clause-Clear |
| `@fhevm/hardhat-plugin-v3` 0.14.1（Zama）                                                 | 测试用的本地模拟链              | BSD-3-Clause-Clear |
| `@openzeppelin/confidential-contracts` 0.5.3                                              | ERC-7984 加密代币标准、安全运算 | MIT                |
| `@openzeppelin/contracts` 5.6.1                                                           | 防重入                          | MIT                |
| Hardhat 3.25.0、viem 2.58.15                                                              | 编译、测试、部署、连接链        | MIT                |
| [AgentPurse](https://github.com/moneymind-agent/agentpurse)，Copyright (c) 2026 Moneymind | 见[先前的作品](#先前的作品)     | MIT                |

`scripts/agent-pay.ts` 的写法参考了 Zama SDK 仓库（v3.10.0）里的 node-viem 示例和加密解密指南。
