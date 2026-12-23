import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

// Default token: official cUSDCMock on BSC testnet (zama-ai/protocol-registry testnet.json). Test token only.
export default buildModule('AgentBudgetModule', (m) => {
  const token = m.getParameter('token', '0xbD875FBC6048461f703691793049Da082CeF9e78');
  const agentBudget = m.contract('AgentBudget', [token]);
  return { agentBudget };
});
