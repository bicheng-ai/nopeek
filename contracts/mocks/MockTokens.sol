// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {ERC7984Freezable} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984Freezable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";

/// Local stand-in for the official USDCMock on BSC testnet (public mint, 6 decimals). Tests only.
contract MockUSDC is ERC20 {
    constructor() ERC20("USDC Mock", "USDCMock") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Local stand-in for the official cUSDCMock (an OpenZeppelin ERC7984ERC20Wrapper). Tests only.
contract MockCUSDC is ERC7984ERC20Wrapper, ZamaBscConfig {
    constructor(IERC20 underlying_)
        ERC7984("Confidential USDC (Mock)", "cUSDCMock", "")
        ERC7984ERC20Wrapper(underlying_)
    {}
}

/// An ERC-7984 token whose transfer returns a fresh handle with transient access only for the caller (the
/// interface promises no more). Tests only: proves AgentBudget keeps its own access to the amounts it stores.
contract MockCUSDCTransientOnly is MockCUSDC {
    constructor(IERC20 underlying_) MockCUSDC(underlying_) {}

    function confidentialTransfer(address to, euint64 amount) public override(ERC7984, IERC7984) returns (euint64 sent) {
        sent = FHE.add(super.confidentialTransfer(to, amount), FHE.asEuint64(0));
        FHE.allowTransient(sent, msg.sender);
    }
}

/// OpenZeppelin's freezable extension on top of the wrapper: a stand-in for a regulated token whose issuer can
/// freeze part of a holder's balance. Tests only: shows what a release does when the token moves less than asked.
contract MockCUSDCFreezable is MockCUSDC, ERC7984Freezable {
    constructor(IERC20 underlying_) MockCUSDC(underlying_) {}

    function freeze(address account, uint64 amount) external {
        _setConfidentialFrozen(account, FHE.asEuint64(amount));
    }

    function _update(address from, address to, euint64 amount)
        internal
        override(ERC7984ERC20Wrapper, ERC7984Freezable)
        returns (euint64)
    {
        return super._update(from, to, amount);
    }

    function decimals() public view override(ERC7984, ERC7984ERC20Wrapper) returns (uint8) {
        return super.decimals();
    }

    function supportsInterface(bytes4 id) public view override(ERC7984, ERC7984ERC20Wrapper) returns (bool) {
        return super.supportsInterface(id);
    }
}
