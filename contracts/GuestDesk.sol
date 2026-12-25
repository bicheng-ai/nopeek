// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/draft-ERC4337Utils.sol";
import {IAccount, PackedUserOperation} from "@openzeppelin/contracts/interfaces/draft-IERC4337.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {AgentBudget} from "./AgentBudget.sol";

/// @title GuestDesk — lets a website visitor act on the testnet demo without a wallet and without gas
/// @notice An ERC-4337 account (entry point 0.7) that is owner and agent of one demo account in AgentBudget. A visitor
/// signs with a throwaway key; this contract pays the gas from its deposit in the entry point. A visitor can pay the
/// demo vendor and take the own payment back while it is held, nothing else.
/// Test money only. What remains possible:
/// - Keys are free, so one person can use up the payments of a day, at the cost of our deposit. The desk is then closed
///   until 00:00 UTC. The loss per day is limited: `paysPerDay` payments and one veto for each, at the capped fee.
/// - Anyone can be the bundler and collect the fee up to `maxFeePerGas`.
/// - Whoever sees an operation before it is mined can copy its encrypted amount into an own payment first: the copier
///   can decrypt that amount and the visitor's payment fails. Whoever sends the operation in a transaction that has
///   used up the FHE limit makes it fail too. Once a payment went through, its amount cannot be used again.
/// - A visitor can decrypt the limits of the demo account: the admin's encrypted inputs fit a guest payment as well.
/// - A bundler can refuse this account for a while when others send it many operations that never get mined.
/// - The admin controls the demo account and can give itself the right to decrypt every amount in it.
contract GuestDesk is ZamaBscConfig, IAccount {
    uint256 public constant MAX_PAY_SEQUENCE = 5; // a guest key can pay with its first 5 operations, vetoes included
    // Not far above what an operation needs: it is charged for all of its preVerificationGas and for a tenth of
    // the call gas it leaves unused, so whoever sends it can take that from the deposit.
    uint256 public constant MAX_CALL_GAS = 2_500_000;
    uint256 public constant MAX_VERIFICATION_GAS = 150_000;
    uint256 public constant MAX_PRE_VERIFICATION_GAS = 100_000;

    address public immutable entryPoint;
    AgentBudget public immutable budget;
    address public immutable admin;

    uint256 public id; // the demo account in AgentBudget
    address public vendor;
    uint256 public paysPerDay; // 0 = closed
    uint256 public maxFeePerGas; // wei

    mapping(uint256 day => uint256) public paysOn;
    mapping(uint256 index => address) public guestOf; // who may still veto payment `index`
    mapping(externalEuint64 => bool) public used;

    event GuestPaid(address indexed guest, uint256 index);

    error NotEntryPoint();
    error NotAdmin();
    error WrongGuest();
    error WrongFunction();
    error TooExpensive();
    error GuestDone();
    error DayFull();
    error NotYourPayment();
    error NoProof();
    error AmountUsed();

    modifier onlyEntryPoint() {
        if (msg.sender != entryPoint) revert NotEntryPoint();
        _;
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    constructor(address entryPoint_, AgentBudget budget_) {
        entryPoint = entryPoint_;
        budget = budget_;
        admin = msg.sender;
    }

    // ───────────────────────────── admin

    /// @notice Acts as the desk: sets up and funds the demo account, takes the deposit out of the entry point.
    function execute(address to, bytes calldata data) external onlyAdmin {
        Address.functionCall(to, data);
    }

    function configure(uint256 id_, address vendor_, uint256 paysPerDay_, uint256 maxFeePerGas_) external onlyAdmin {
        id = id_;
        vendor = vendor_;
        paysPerDay = paysPerDay_;
        maxFeePerGas = maxFeePerGas_;
    }

    // ───────────────────────────── validation (ERC-7562: own storage only, no clock)

    /// @notice The guest is the key of the nonce, so guests do not wait for each other. The call must be guestPay or
    /// guestVeto, both of which start with (guest, day). The entry point checks that `day` (UTC) is today.
    /// The deposit has to cover the gas: nothing is sent for missing funds.
    function validateUserOp(PackedUserOperation calldata op, bytes32 opHash, uint256)
        external
        onlyEntryPoint
        returns (uint256)
    {
        // uint24: a larger day would wrap around in the 48-bit times below and pass for today, with a fresh quota.
        (address guest, uint24 day) = abi.decode(op.callData[4:68], (address, uint24));
        if (op.nonce >> 64 != uint160(guest)) revert WrongGuest();
        if (
            ERC4337Utils.maxFeePerGas(op) > maxFeePerGas || ERC4337Utils.callGasLimit(op) > MAX_CALL_GAS
                || ERC4337Utils.verificationGasLimit(op) > MAX_VERIFICATION_GAS
                || op.preVerificationGas > MAX_PRE_VERIFICATION_GAS || op.paymasterAndData.length != 0
        ) revert TooExpensive();

        (address signer, ECDSA.RecoverError error,) =
            ECDSA.tryRecover(MessageHashUtils.toEthSignedMessageHash(opHash), op.signature);
        if (error != ECDSA.RecoverError.NoError || signer != guest) return ERC4337Utils.SIG_VALIDATION_FAILED;

        bytes4 selector = bytes4(op.callData);
        if (selector == this.guestPay.selector) {
            if (uint64(op.nonce) >= MAX_PAY_SEQUENCE) revert GuestDone();
            if (paysOn[day]++ >= paysPerDay) revert DayFull();
        } else if (selector == this.guestVeto.selector) {
            // One veto per payment: without a quota of its own, a full day does not keep anyone from saying NO.
            uint256 index = uint256(bytes32(op.callData[68:100]));
            if (guestOf[index] != guest) revert NotYourPayment();
            delete guestOf[index];
        } else {
            revert WrongFunction();
        }
        uint48 start = uint48(day) * 1 days;
        return ERC4337Utils.packValidationData(true, start, start + 1 days - 1);
    }

    // ───────────────────────────── guests

    /// @notice Pays the demo vendor. Encrypt for contract = AgentBudget, user = this contract. The guest may decrypt
    /// the amount and the held part of this payment.
    function guestPay(address guest, uint24, externalEuint64 encAmount, bytes calldata proof) external onlyEntryPoint {
        // Without a proof AgentBudget takes any value this contract may use: the amounts of other guests, the balance,
        // the limits. The same goes for a copied amount. The guest could decrypt it from the new payment.
        if (proof.length == 0) revert NoProof();
        if (used[encAmount]) revert AmountUsed();
        used[encAmount] = true;

        uint256 index = budget.paymentCount(id);
        guestOf[index] = guest;
        budget.pay(id, vendor, encAmount, proof, bytes32(uint256(uint160(guest))));
        (,, euint64 amount,, euint64 held,,) = budget.payments(id, index);
        FHE.allow(amount, guest);
        FHE.allow(held, guest);
        emit GuestPaid(guest, index);
    }

    /// @notice Takes a held payment back into the demo budget. The validation checked that it is the guest's.
    function guestVeto(address, uint24, uint256 index) external onlyEntryPoint {
        budget.veto(id, index);
    }
}
