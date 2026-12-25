# Third-party notices

## Test keys in the website files

The built website contains a recovery phrase (`test test …`) and two private keys. They are public test values that ship inside Zama's packages `@fhevm/sdk` and `@fhevm/host-contracts-cleartext`. NoPeek does not use them.

## AgentPurse

Two lines in `pay` (`contracts/AgentBudget.sol`) that split an amount into "paid now" and "held" match code in [AgentPurse](https://github.com/moneymind-agent/agentpurse), which is under the MIT license:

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
