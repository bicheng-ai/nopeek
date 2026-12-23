// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import {FHESafeMath} from "@openzeppelin/confidential-contracts/utils/FHESafeMath.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title AgentBudget — confidential budget wallet for AI agents
/// @notice An owner funds an encrypted budget for an AI agent. The agent pays allow-listed vendors from it.
/// Budget, balance, spent total, every limit (per payment, per period, hold threshold) and every payment amount
/// are FHE-encrypted. The owner and the agent read their account, the limits are the owner's alone; the auditor
/// reads only what the owner chooses to share.
/// Addresses, timing, memos and which function ran stay public. ACL grants can never be revoked.
contract AgentBudget is ZamaBscConfig, ReentrancyGuard, IERC7984Receiver {
    enum HoldStatus {
        None, // paid with no hold policy set: nothing to release or veto
        Pending,
        Released,
        Vetoed
    }

    struct Account {
        address owner; // human principal: funds, reclaims, manages
        address agent; // AI agent hot wallet: may only pay allow-listed vendors
        address auditor; // reads only what the owner shares
        bool paused;
        euint64 balance; // unspent budget
        euint64 spent; // total paid out or held for release; a veto takes its amount back off
        euint64 perTxCap; // owner-set ceiling for one payment; unset = no cap
        euint64 sharedBalance; // last shareTotals() snapshot
        euint64 sharedSpent;
        euint64 periodCap; // owner-set ceiling for the total paid in one period; unset = no cap
        euint64 periodSpent; // accepted in period `periodIndex`; stale once that period is over, until the next pay
        uint32 periodLength; // seconds, public
        uint64 periodIndex; // block.timestamp / periodLength when periodSpent was last reset
        euint64 holdThreshold; // owner-set: a payment above it waits for release; unset = nothing is ever held
        uint32 holdSeconds; // how long the owner has to veto before anyone may release, public
    }

    struct Payment {
        address vendor;
        uint64 timestamp;
        euint64 amount; // what left the budget (paid at once + held): 0 if the request was over a limit
        bytes32 memo; // public
        euint64 held; // the part waiting for release: all of `amount` or 0. Owner-only. Unset with no hold policy
        uint64 releaseAt; // from this time on anyone may release
        HoldStatus status;
    }

    /// Releases run one token transfer after another on the same pooled balance, so their HCU depth adds up
    /// (limit 5M per transaction): measured in test "releaseMany".
    uint256 public constant MAX_RELEASE_BATCH = 8;

    IERC7984 public immutable token;

    uint256 public accountCount;
    mapping(uint256 id => Account) internal _accounts;
    mapping(uint256 id => mapping(address vendor => bool)) public isVendor;
    mapping(uint256 id => Payment[]) public payments;

    // Events carry ids and addresses only, never amounts.
    event AccountOpened(uint256 indexed id, address indexed owner, address indexed agent, address auditor);
    event Funded(uint256 indexed id);
    event Paid(uint256 indexed id, address indexed vendor, uint256 index, bytes32 memo);
    event Reclaimed(uint256 indexed id);
    event VendorSet(uint256 indexed id, address indexed vendor, bool allowed);
    event PausedSet(uint256 indexed id, bool paused);
    event AgentSet(uint256 indexed id, address indexed agent);
    event AuditorSet(uint256 indexed id, address indexed auditor);
    event PerTxCapSet(uint256 indexed id);
    event PeriodCapSet(uint256 indexed id, uint32 periodLength);
    event HoldPolicySet(uint256 indexed id, uint32 holdSeconds);
    event Released(uint256 indexed id, uint256 index);
    event Vetoed(uint256 indexed id, uint256 index);
    event PaymentsShared(uint256 indexed id, address indexed auditor, uint256[] indexes);
    event TotalsShared(uint256 indexed id, address indexed auditor);

    error NotToken();
    error NotOwner();
    error NotAgent();
    error UnknownAccount();
    error VendorNotAllowed();
    error AccountPaused();
    error ZeroAddress();
    error BadVendor();
    error BadPeriod();
    error NotPending();
    error TooEarly();
    error TooMany();

    constructor(IERC7984 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    // ───────────────────────────── account setup (plaintext: addresses are public anyway)

    function openAccount(address agent, address auditor) external returns (uint256 id) {
        if (agent == address(0) || auditor == address(0)) revert ZeroAddress();
        id = ++accountCount;
        Account storage a = _accounts[id];
        a.owner = msg.sender;
        a.agent = agent;
        a.auditor = auditor;
        a.balance = FHE.asEuint64(0);
        a.spent = a.balance;
        _allowTotals(a);
        emit AccountOpened(id, msg.sender, agent, auditor);
    }

    function setVendor(uint256 id, address vendor, bool allowed) external {
        _owned(id);
        // A plain transfer to this contract or to the token is never credited to an account: refuse both as vendors.
        if (vendor == address(0) || vendor == address(this) || vendor == address(token)) revert BadVendor();
        isVendor[id][vendor] = allowed;
        emit VendorSet(id, vendor, allowed);
    }

    function setPaused(uint256 id, bool paused) external {
        _owned(id).paused = paused;
        emit PausedSet(id, paused);
    }

    /// @notice Replace the agent key. The old key keeps read access to values it was already granted (ACL grants
    /// cannot be revoked) but gets none of the new ones.
    function setAgent(uint256 id, address agent) external {
        Account storage a = _owned(id);
        if (agent == address(0)) revert ZeroAddress();
        a.agent = agent;
        _allowTotals(a);
        if (FHE.isInitialized(a.periodSpent)) FHE.allow(a.periodSpent, agent);
        emit AgentSet(id, agent);
    }

    function setAuditor(uint256 id, address auditor) external {
        Account storage a = _owned(id);
        if (auditor == address(0)) revert ZeroAddress();
        a.auditor = auditor;
        emit AuditorSet(id, auditor);
    }

    /// @notice Owner sets the encrypted ceiling for a single payment. Only the owner can decrypt it.
    function setPerTxCap(uint256 id, externalEuint64 encCap, bytes calldata proof) external {
        Account storage a = _owned(id);
        a.perTxCap = FHE.fromExternal(encCap, proof);
        FHE.allowThis(a.perTxCap);
        FHE.allow(a.perTxCap, a.owner);
        emit PerTxCapSet(id);
    }

    /// @notice Owner sets the encrypted ceiling for the total paid in one period of `periodLength` seconds (the
    /// length is public). Periods are aligned to the clock: period number = block.timestamp / periodLength.
    /// Only the owner can decrypt the cap. Changing the length restarts the count; changing only the cap does not.
    function setPeriodCap(uint256 id, externalEuint64 encCap, bytes calldata proof, uint32 periodLength) external {
        Account storage a = _owned(id);
        if (periodLength == 0) revert BadPeriod();
        a.periodCap = FHE.fromExternal(encCap, proof);
        FHE.allowThis(a.periodCap);
        FHE.allow(a.periodCap, a.owner);
        if (periodLength != a.periodLength) {
            a.periodLength = periodLength;
            a.periodIndex = type(uint64).max; // no real period: the next line starts a fresh one
        }
        _rollPeriod(a);
        emit PeriodCapSet(id, periodLength);
    }

    /// @notice Owner sets the encrypted threshold above which a payment is held for `holdSeconds` (public) instead
    /// of paid at once. Only the owner can decrypt it. Applies to payments made from now on. `holdSeconds` is the
    /// owner's veto window and cannot be 0.
    function setHoldPolicy(uint256 id, externalEuint64 encThreshold, bytes calldata proof, uint32 holdSeconds)
        external
    {
        Account storage a = _owned(id);
        if (holdSeconds == 0) revert BadPeriod(); // 0 = no time to veto: the agent could release at once
        a.holdThreshold = FHE.fromExternal(encThreshold, proof);
        FHE.allowThis(a.holdThreshold);
        FHE.allow(a.holdThreshold, a.owner);
        a.holdSeconds = holdSeconds;
        emit HoldPolicySet(id, holdSeconds);
    }

    // ───────────────────────────── money in

    /// @notice Called by the token on `confidentialTransferAndCall`. `data` = abi.encode(uint256 id).
    /// Only the account owner may fund. `amount` is what actually arrived (0 if the owner could not cover it).
    function onConfidentialTransferReceived(address, address from, euint64 amount, bytes calldata data)
        external
        nonReentrant
        returns (ebool)
    {
        if (msg.sender != address(token)) revert NotToken();
        uint256 id = abi.decode(data, (uint256));
        Account storage a = _get(id);
        if (from != a.owner) revert NotOwner();
        // Cannot wrap: the sum of all balances never exceeds the token's uint64 total supply.
        a.balance = FHE.add(a.balance, amount);
        _allowTotals(a);
        emit Funded(id);
        ebool ok = FHE.asEbool(true);
        FHE.allowThis(ok);
        FHE.allowTransient(ok, msg.sender);
        return ok;
    }

    // ───────────────────────────── money out

    /// @notice The agent pays an allow-listed vendor. A request above the balance, the per-payment cap or what is
    /// left of the period cap moves 0 instead of reverting (a revert would leak the comparison). The payment is
    /// recorded either way. With a hold policy, an accepted amount above the threshold stays here until release;
    /// at or under it, it is paid at once. Both run the same operations and leave the budget at once.
    function pay(uint256 id, address vendor, externalEuint64 encAmount, bytes calldata proof, bytes32 memo)
        external
        nonReentrant
    {
        Account storage a = _get(id);
        if (msg.sender != a.agent) revert NotAgent();
        if (a.paused) revert AccountPaused();
        if (!isVendor[id][vendor]) revert VendorNotAllowed();
        euint64 approved = _approve(a, FHE.fromExternal(encAmount, proof));
        Payment storage p = payments[id].push();
        p.vendor = vendor;
        p.timestamp = uint64(block.timestamp);
        p.memo = memo;
        if (FHE.isInitialized(a.holdThreshold)) {
            euint64 instant = FHE.select(FHE.le(approved, a.holdThreshold), approved, FHE.asEuint64(0));
            p.held = FHE.sub(approved, instant);
            FHE.allowThis(p.held);
            FHE.allow(p.held, a.owner); // not the agent: one payment would tell it which side of the threshold it is
            p.releaseAt = uint64(block.timestamp) + a.holdSeconds;
            p.status = HoldStatus.Pending;
            p.amount = FHE.add(_send(vendor, instant), p.held);
        } else {
            p.amount = _send(vendor, approved);
        }
        _book(a, p.amount);
        emit Paid(id, vendor, payments[id].length - 1, memo);
    }

    /// @notice Sends the held part of a payment (possibly 0) to its vendor once the hold time is over. Anyone may
    /// call, so the vendor depends on neither the owner nor the agent. Not while the account is paused.
    function release(uint256 id, uint256 index) external nonReentrant {
        _release(_get(id), id, index);
    }

    /// @notice Release several payments at once. Fails as a whole if one of them cannot be released.
    function releaseMany(uint256 id, uint256[] calldata indexes) external nonReentrant {
        if (indexes.length > MAX_RELEASE_BATCH) revert TooMany();
        Account storage a = _get(id);
        for (uint256 i = 0; i < indexes.length; i++) _release(a, id, indexes[i]);
    }

    /// @notice The owner cancels a payment that has not been released yet (also after the hold time, also while
    /// paused). The held part goes back to the budget. The period spend is not given back.
    function veto(uint256 id, uint256 index) external {
        Account storage a = _owned(id);
        Payment storage p = payments[id][index];
        if (p.status != HoldStatus.Pending) revert NotPending();
        p.status = HoldStatus.Vetoed;
        a.balance = FHE.add(a.balance, p.held);
        a.spent = FHE.sub(a.spent, p.held); // cannot wrap: pay added at least this much
        _allowTotals(a);
        emit Vetoed(id, index);
    }

    /// @notice The owner takes back unspent budget. Over-balance requests move 0. Works while paused.
    function reclaim(uint256 id, externalEuint64 encAmount, bytes calldata proof) external nonReentrant {
        Account storage a = _owned(id);
        euint64 amt = FHE.fromExternal(encAmount, proof);
        a.balance = FHE.sub(a.balance, _send(a.owner, FHE.select(FHE.le(amt, a.balance), amt, FHE.asEuint64(0))));
        _allowTotals(a);
        emit Reclaimed(id);
    }

    // ───────────────────────────── selective disclosure (grants are permanent)

    /// @notice Let the current auditor decrypt the chosen payments of this account.
    function shareWithAuditor(uint256 id, uint256[] calldata indexes) external {
        Account storage a = _owned(id);
        for (uint256 i = 0; i < indexes.length; i++) {
            FHE.allow(payments[id][indexes[i]].amount, a.auditor);
        }
        emit PaymentsShared(id, a.auditor, indexes);
    }

    /// @notice Let the current auditor decrypt the balance and spent total as they are right now. Any later change
    /// creates new ciphertexts the auditor cannot read: this is a point-in-time snapshot.
    function shareTotals(uint256 id) external {
        Account storage a = _owned(id);
        a.sharedBalance = FHE.allow(a.balance, a.auditor);
        a.sharedSpent = FHE.allow(a.spent, a.auditor);
        emit TotalsShared(id, a.auditor);
    }

    // ───────────────────────────── views (handles only; decrypting needs ACL access)

    function accountInfo(uint256 id) external view returns (address owner, address agent, address auditor, bool paused) {
        Account storage a = _accounts[id];
        return (a.owner, a.agent, a.auditor, a.paused);
    }

    function accountHandles(uint256 id) external view returns (euint64 balance, euint64 spent, euint64 perTxCap) {
        Account storage a = _accounts[id];
        return (a.balance, a.spent, a.perTxCap);
    }

    /// The handles of the last shareTotals() snapshot (zero until the first one).
    function sharedTotals(uint256 id) external view returns (euint64 balance, euint64 spent) {
        Account storage a = _accounts[id];
        return (a.sharedBalance, a.sharedSpent);
    }

    /// The period cap and hold settings. `periodSpent` belongs to period `periodIndex`: if
    /// block.timestamp / periodLength is already larger, nothing has been spent in the current period yet.
    function policy(uint256 id)
        external
        view
        returns (
            euint64 periodCap,
            euint64 periodSpent,
            uint32 periodLength,
            uint64 periodIndex,
            euint64 holdThreshold,
            uint32 holdSeconds
        )
    {
        Account storage a = _accounts[id];
        return (a.periodCap, a.periodSpent, a.periodLength, a.periodIndex, a.holdThreshold, a.holdSeconds);
    }

    function paymentCount(uint256 id) external view returns (uint256) {
        return payments[id].length;
    }

    // ───────────────────────────── internals

    function _release(Account storage a, uint256 id, uint256 index) internal {
        if (a.paused) revert AccountPaused();
        Payment storage p = payments[id][index];
        if (p.status != HoldStatus.Pending) revert NotPending();
        if (block.timestamp < p.releaseAt) revert TooEarly();
        p.status = HoldStatus.Released;
        // The pool always covers a held amount: it left the account balance at pay time and stayed here.
        _send(p.vendor, p.held);
        emit Released(id, index);
    }

    /// Sends `amount` from this contract and returns what actually moved (ERC-7984 may move less).
    function _send(address to, euint64 amount) internal returns (euint64 sent) {
        FHE.allowTransient(amount, address(token));
        sent = token.confidentialTransfer(to, amount);
    }

    /// The amount if it passes every limit of the account, otherwise 0.
    function _approve(Account storage a, euint64 amt) internal returns (euint64) {
        ebool ok = FHE.le(amt, a.balance);
        if (FHE.isInitialized(a.perTxCap)) ok = FHE.and(ok, FHE.le(amt, a.perTxCap));
        if (FHE.isInitialized(a.periodCap)) {
            _rollPeriod(a);
            // What is left this period = cap - min(cap, spent): 0, not a wrap, if the owner lowered the cap below
            // what is already spent. Comparing against it also avoids the wrap of spent + amt.
            ok = FHE.and(ok, FHE.le(amt, FHE.sub(a.periodCap, FHE.min(a.periodCap, a.periodSpent))));
        }
        return FHE.select(ok, amt, FHE.asEuint64(0));
    }

    /// Takes `out` (what left the budget) off the balance and adds it to the totals. Grants owner and agent.
    function _book(Account storage a, euint64 out) internal {
        if (FHE.isInitialized(a.periodCap)) {
            a.periodSpent = FHE.add(a.periodSpent, out); // cannot wrap: out <= what was left this period
            _grant(a.periodSpent, a);
        }
        a.balance = FHE.sub(a.balance, out);
        // Money can come back and be spent again, so lifetime spend can pass 2^64 although the supply cannot:
        // stick at the maximum rather than wrap to a small, believable number.
        a.spent = FHESafeMath.saturatingAdd(a.spent, out);
        _allowTotals(a);
        // Do not rely on the token leaving us a permanent grant: shareWithAuditor re-grants this handle later.
        _grant(out, a);
    }

    /// Starts a new period (spend back to 0) when the clock has moved past the one `periodSpent` belongs to.
    function _rollPeriod(Account storage a) internal {
        uint64 index = uint64(block.timestamp / a.periodLength);
        if (index == a.periodIndex) return;
        a.periodIndex = index;
        a.periodSpent = FHE.asEuint64(0);
        _grant(a.periodSpent, a);
    }

    /// Balance and spent total: this contract, the owner and the current agent.
    function _allowTotals(Account storage a) internal {
        _grant(a.balance, a);
        _grant(a.spent, a);
    }

    function _grant(euint64 h, Account storage a) internal {
        FHE.allowThis(h);
        FHE.allow(h, a.owner);
        FHE.allow(h, a.agent);
    }

    function _get(uint256 id) internal view returns (Account storage a) {
        a = _accounts[id];
        if (a.owner == address(0)) revert UnknownAccount();
    }

    function _owned(uint256 id) internal view returns (Account storage a) {
        a = _get(id);
        if (msg.sender != a.owner) revert NotOwner();
    }
}
