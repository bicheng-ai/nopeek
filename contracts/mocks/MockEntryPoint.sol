// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {IAccount, IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/draft-IERC4337.sol";
import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/draft-ERC4337Utils.sol";

/// Local stand-in for the ERC-4337 entry point 0.7: same hash, nonces, order of checks and error texts, but no gas
/// accounting and no deposits. Tests only.
contract MockEntryPoint {
    mapping(address sender => mapping(uint192 key => uint64)) internal _sequence;

    event UserOperationEvent(
        bytes32 indexed userOpHash,
        address indexed sender,
        address indexed paymaster,
        uint256 nonce,
        bool success,
        uint256 actualGasCost,
        uint256 actualGasUsed
    );
    event UserOperationRevertReason(bytes32 indexed userOpHash, address indexed sender, uint256 nonce, bytes revertReason);

    function getNonce(address sender, uint192 key) external view returns (uint256) {
        return (uint256(key) << 64) | _sequence[sender][key];
    }

    function getUserOpHash(PackedUserOperation calldata op) public view returns (bytes32) {
        bytes32 fields = keccak256(
            abi.encode(
                op.sender,
                op.nonce,
                keccak256(op.initCode),
                keccak256(op.callData),
                op.accountGasLimits,
                op.preVerificationGas,
                op.gasFees,
                keccak256(op.paymasterAndData)
            )
        );
        return keccak256(abi.encode(fields, address(this), block.chainid));
    }

    /// Validates every operation first and runs them afterwards, like the real one.
    function handleOps(PackedUserOperation[] calldata ops, address payable) external {
        for (uint256 i = 0; i < ops.length; i++) _validate(ops[i], i);
        for (uint256 i = 0; i < ops.length; i++) {
            PackedUserOperation calldata op = ops[i];
            bytes32 opHash = getUserOpHash(op);
            (bool ok, bytes memory reason) = op.sender.call{gas: ERC4337Utils.callGasLimit(op)}(op.callData);
            if (!ok) emit UserOperationRevertReason(opHash, op.sender, op.nonce, reason);
            emit UserOperationEvent(opHash, op.sender, address(0), op.nonce, ok, 0, 0);
        }
    }

    function _validate(PackedUserOperation calldata op, uint256 i) internal {
        uint256 data;
        try IAccount(op.sender).validateUserOp(op, getUserOpHash(op), 0) returns (uint256 result) {
            data = result;
        } catch (bytes memory reason) {
            revert IEntryPoint.FailedOpWithRevert(i, "AA23 reverted", reason);
        }
        if (_sequence[op.sender][uint192(op.nonce >> 64)]++ != uint64(op.nonce))
            revert IEntryPoint.FailedOp(i, "AA25 invalid account nonce");
        (address aggregator, bool outOfTimeRange) = ERC4337Utils.getValidationData(data);
        if (aggregator != address(0)) revert IEntryPoint.FailedOp(i, "AA24 signature error");
        if (outOfTimeRange) revert IEntryPoint.FailedOp(i, "AA22 expired or not due");
    }
}
