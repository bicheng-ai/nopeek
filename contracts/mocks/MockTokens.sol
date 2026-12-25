// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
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
/// freeze part of a holder's balance (a transfer above the rest moves 0). Tests only.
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

/// A token that silently moves at most `ceiling` per transfer: the rest stays with the sender. Tests only.
contract MockCUSDCShort is MockCUSDC {
    uint64 public ceiling = type(uint64).max;

    constructor(IERC20 underlying_) MockCUSDC(underlying_) {}

    function setCeiling(uint64 ceiling_) external {
        ceiling = ceiling_;
    }

    function _update(address from, address to, euint64 amount) internal override returns (euint64) {
        return super._update(from, to, FHE.min(amount, ceiling));
    }
}

/// A token that calls its caller back during a transfer. It can own an account itself (`exec`), so the call back
/// carries the owner's rights. Tests only: proves that veto is closed while pay or release is running.
contract MockCUSDCReentrant is MockCUSDC {
    bytes public callback;
    bool public entered;
    bytes public lastError;

    constructor(IERC20 underlying_) MockCUSDC(underlying_) {}

    function exec(address to, bytes calldata data) external {
        (bool ok, ) = to.call(data);
        require(ok, "exec failed");
    }

    function setCallback(bytes calldata data) external {
        callback = data;
    }

    function confidentialTransfer(address to, euint64 amount) public override(ERC7984, IERC7984) returns (euint64 sent) {
        sent = super.confidentialTransfer(to, amount);
        if (callback.length > 0) (entered, lastError) = msg.sender.call(callback);
    }
}

/// A token that turned hostile: it reports a number of its choice as the amount that moved, on transfers and in a
/// funding that never happened. Tests only.
contract MockCUSDCLying is MockCUSDC {
    euint64 internal _claim;

    constructor(IERC20 underlying_) MockCUSDC(underlying_) {}

    /// Any handle, also one the token has no access to. Zero = tell the truth.
    function claim(euint64 handle) external {
        _claim = handle;
    }

    function claimNumber(uint64 value, address budget) external {
        _claim = FHE.asEuint64(value);
        FHE.allowThis(_claim);
        FHE.allow(_claim, budget);
    }

    function fakeFunding(IERC7984Receiver budget, address from, uint256 id) external {
        budget.onConfidentialTransferReceived(from, from, _claim, abi.encode(id));
    }

    function confidentialTransfer(address to, euint64 amount) public override(ERC7984, IERC7984) returns (euint64 sent) {
        sent = super.confidentialTransfer(to, amount);
        if (FHE.isInitialized(_claim)) sent = _claim;
    }
}
