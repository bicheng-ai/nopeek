# Third-party notices

## Test keys in the website files

The built website contains a recovery phrase (`test test …`) and two private keys. They are public test values that ship inside Zama's packages `@fhevm/sdk` and `@fhevm/host-contracts-cleartext`. NoPeek does not use them.

## AgentPurse

Six lines in `contracts/AgentBudget.sol` match code in [`AgentPurse.sol`](https://github.com/moneymind-agent/agentpurse/blob/0d41fe641498c0eca0359a676d22455c918c5db4/contracts/contracts/AgentPurse.sol). The ideas that both projects share are listed under [prior work](README.md#prior-work) in the README.

| Function in `AgentBudget.sol`   | Line in `AgentPurse.sol`                                                                       | Match                                         |
| ------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `_withoutHold` (no hold window) | `euint64 instant = FHE.select(FHE.le(approved, _payeeThreshold), approved, FHE.asEuint64(0));` | Same expression, other names; ours returns it |
| `pay`                           | `held = FHE.sub(approved, instant);`                                                           | Apart from `p.`                               |
| `_approve`                      | `a.strikes = FHE.add(a.strikes, FHE.asEuint64(FHE.not(ok)));`                                  | Apart from names                              |
| `_approve`                      | `approved = FHE.select(ok, asked, FHE.asEuint64(0));`                                          | Same expression, other names; ours returns it |
| `_send`                         | `FHE.allowTransient(amount, address(token));`                                                  | Word for word                                 |
| `_send`                         | `sent = token.confidentialTransfer(to, amount);`                                               | Word for word                                 |

The refusal limit (`setRefusalLimit`) follows its idea of strikes, and the hold with a veto follows its holds. AgentPurse is under the MIT license:

```text
MIT License

Copyright (c) 2026 Moneymind

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Website

The licenses of the packages bundled into the website are in [web/public/licenses.txt](web/public/licenses.txt).
