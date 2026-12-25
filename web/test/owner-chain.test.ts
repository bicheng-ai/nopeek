// Read-only against BSC testnet, as chain.test.ts: no wallet, no key, no transaction.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { toFunctionSignature, type Abi, type AbiFunction, type Address } from 'viem';
import { budgetAbi, chain, mined } from '../src/owner/chain.ts';
import { publicClient } from '../src/chain.ts';
import record from '../src/desk.json' with { type: 'json' };

const SOMEBODY = '0x1111111111111111111111111111111111111111';
const SHOP = '0x71051344efC0F461a9177eC0E8fd9d7041daD9f2';
const artifact = new URL('../../artifacts/contracts/AgentBudget.sol/AgentBudget.json', import.meta.url);

test('the calls of this page are those of the contract', { skip: !existsSync(artifact) && 'not compiled' }, () => {
  const { abi } = JSON.parse(readFileSync(artifact, 'utf8')) as { abi: Abi };
  const say = (list: Abi) =>
    new Map(
      (list.filter((x) => x.type === 'function') as AbiFunction[]).map((f) => [
        toFunctionSignature(f),
        `${f.stateMutability} ${f.outputs.map((o) => o.type).join()}`,
      ]),
    );
  const contract = say(abi);
  const page = say(budgetAbi);
  assert.ok(page.size > 20);
  for (const [name, rest] of page) assert.equal(contract.get(name), rest, name);
});

test('reads a whole account from the contract that is on chain, never from before a transaction of this page', async () => {
  const id = BigInt(record.accountId);
  const seen = await publicClient.getBlockNumber({ cacheTime: 0 });
  mined(seen);
  const account = await chain.read(id, SOMEBODY, [SHOP, SOMEBODY]);
  assert.deepEqual(account.vendors, [SHOP]);
  assert.ok(BigInt(account.perPay) && BigInt(account.free) && account.holdSeconds === 3600);
  assert.equal(account.windowSeconds, 0);
  const { timestamp } = await publicClient.getBlock({ blockNumber: seen });
  assert.ok(account.time >= Number(timestamp));
});

test('finds the accounts of an owner without reading any event', async () => {
  const id = BigInt(record.accountId);
  const [owner] = await publicClient.readContract({
    address: record.agentBudget as Address,
    abi: budgetAbi,
    functionName: 'accountInfo',
    args: [id],
  });
  assert.ok((await chain.find(owner)).includes(id));
  assert.deepEqual(await chain.find(SOMEBODY), []);
});
