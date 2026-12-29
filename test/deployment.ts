// Whoever downloads the repository needs this record to start the payment programs. It was missing once, and no other test
// noticed, because they all use a made-up record.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';

const json = (path: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', path), 'utf8')) as Record<string, unknown>;

void it('the repository carries the address and the interface of the contract that the website uses', function () {
  const record = 'ignition/deployments/chain-97';
  const address = json(`${record}/deployed_addresses.json`)['AgentBudgetModule#AgentBudget'];
  assert.equal(address, json('web/src/desk.json').agentBudget);
  const { abi } = json(`${record}/artifacts/AgentBudgetModule#AgentBudget.json`);
  assert.deepEqual(abi, json('artifacts/contracts/AgentBudget.sol/AgentBudget.json').abi);
});
