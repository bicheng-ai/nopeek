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
        euint64 spent; // total paid out or held for release, minus what came back; sticks at the uint64 maximum
        euint64 perTxCap; // owner-set ceiling for one payment; unset = no cap
        euint64 sharedBalance; // last shareTotals() snapshot
        euint64 sharedSpent;
        euint64 periodCap; // owner-set ceiling for the total paid in one period; unset = no cap
        euint64 periodSpent; // accepted in period `periodIndex`; stale once that period is over, until the next pay
        uint32 periodLength; // seconds, public
        uint64 periodIndex; // block.timestamp / periodLength when periodSpent was last reset
        euint64 holdThreshold; // owner-set: what may leave without waiting for release; unset = nothing is ever held
        uint32 holdSeconds; // how long the owner has to veto before anyone may release, public
        euint64 refused; // payments refused since the owner last set the refusal limit. Owner-only
        uint32 holdWindow; // the threshold is for the sum of so many seconds, public; 0 = for each payment alone
        uint64 holdWindowIndex; // block.timestamp / holdWindow when `unheld` was last reset
        euint64 unheld; // approved to leave without waiting in window `holdWindowIndex`; a token can move less. Owner-only
        euint64 refusalLimit; // owner-set: that many refusals lock the agent out; unset = never
    }

    struct Payment {
        address vendor;
        uint64 timestamp;
        // What left the budget at pay time (paid at once + held): 0 if the request was over a limit.
        // Does not change when the token refuses the release: the token's transfers tell what the vendor received.
        euint64 amount;
        bytes32 memo; // public
        euint64 held; // the part waiting for release: all of `amount` or 0. Owner-only. Unset with no hold policy
        uint64 releaseAt; // from this time on anyone may release
        HoldStatus status;
    }

    /// Releases run one token transfer after another on the same pooled balance, so their HCU total and depth add up
    /// (limits 20M and 5M per transaction). 8 use about half of the total with a plain ERC-7984 token, measured in
    /// test "releaseMany". A token with extra rules costs more: only 5 fit with OpenZeppelin's freezable one (depth).
    /// Measure again before choosing one. Releasing one by one always remains.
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
    event HoldPolicySet(uint256 indexed id, uint32 holdSeconds, uint32 windowSeconds);
    event RefusalLimitSet(uint256 indexed id);
    event Released(uint256 indexed id, uint256 index);
    event Vetoed(uint256 indexed id, uint256 index);
    event PaymentsShared(uint256 indexed id, address indexed auditor, uint256[] indexes);
    event TotalsShared(uint256 indexed id, address indexed auditor);

    error NotToken();
    error NotTokenHandle();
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
    /// With `windowSeconds` the threshold is what may go out without waiting in one window of that length, all
    /// payments and vendors together, so that a large amount cut into small ones is held as well. A payment that does
    /// not fit is held as a whole, a smaller one after it can still fit. With 0 each payment is looked at alone.
    /// Windows are aligned to the clock, like the periods: around a boundary up to twice the threshold can go out
    /// without waiting. Every call restarts the count.
    function setHoldPolicy(
        uint256 id,
        externalEuint64 encThreshold,
        bytes calldata proof,
        uint32 holdSeconds,
        uint32 windowSeconds
    ) external {
        Account storage a = _owned(id);
        if (holdSeconds == 0) revert BadPeriod(); // 0 = no time to veto: the agent could release at once
        a.holdThreshold = FHE.fromExternal(encThreshold, proof);
        FHE.allowThis(a.holdThreshold);
        FHE.allow(a.holdThreshold, a.owner);
        a.holdSeconds = holdSeconds;
        a.holdWindow = windowSeconds;
        a.holdWindowIndex = type(uint64).max; // no real window: the next payment starts a fresh one
        emit HoldPolicySet(id, holdSeconds, windowSeconds);
    }

    /// @notice Owner sets the encrypted number of refused payments after which every further one moves 0 as well, until
    /// the owner calls this again, which restarts the count. A limit of 0 locks at once, a huge one never.
    /// Without it the agent can search for the hidden limits at no cost. The number is a secret like the limits: who
    /// knows it stops one try before the lock. Nothing on chain tells that an account is locked. The agent notices when
    /// an amount that used to go through moves 0.
    /// An honest mistake counts too, and so does a bill over a limit that a vendor sends to an agent that pays every
    /// bill: it can lock the agent out for all vendors. Replacing the agent does not restart the count. Payments that
    /// are held already still go out when their time is over: veto them, or pause first.
    /// The idea is from AgentPurse (github.com/moneymind-agent/agentpurse, MIT), where it is called strikes.
    function setRefusalLimit(uint256 id, externalEuint64 encLimit, bytes calldata proof) external {
        Account storage a = _owned(id);
        a.refusalLimit = FHE.fromExternal(encLimit, proof);
        FHE.allowThis(a.refusalLimit);
        FHE.allow(a.refusalLimit, a.owner);
        a.refused = FHE.asEuint64(0);
        FHE.allowThis(a.refused);
        FHE.allow(a.refused, a.owner);
        emit RefusalLimitSet(id);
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
        // Here and in _send: a hostile token could otherwise name an account's number as the amount that moved, and an
        // accomplice would read it in its own balance. A number the token made up itself still passes.
        if (!FHE.isAllowed(amount, msg.sender)) revert NotTokenHandle();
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
    /// left of the period cap, or from an agent that is locked out (setRefusalLimit), moves 0 instead of reverting (a
    /// revert would leak the comparison). The payment is recorded either way. With a hold policy, an accepted amount
    /// above the threshold (with a window: above what is left of it) stays here until release; otherwise it is paid at
    /// once. Both run the same operations and leave the budget at once.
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
            euint64 instant = _withoutHold(a, approved);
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
    /// Whatever the token does not move goes back to the budget; the status is Released either way, so it does not
    /// prove that the vendor was paid: the vendor decrypts what it received. If that is too little, the agent has to
    /// pay again, and the period spend is not given back. Anyone can cause this while the token refuses transfers:
    /// the owner pauses first, then nothing can be released.
    /// A token that takes a fee from this contract and reports less than what left it cannot be used: the fee would be
    /// put back on the balance here (and stay on it in pay and reclaim) although the pool no longer holds it.
    function release(uint256 id, uint256 index) external nonReentrant {
        Account storage a = _get(id);
        _release(a, id, index);
        _allowTotals(a);
    }

    /// @notice Release several payments at once. Fails as a whole if one of them cannot be released.
    function releaseMany(uint256 id, uint256[] calldata indexes) external nonReentrant {
        if (indexes.length > MAX_RELEASE_BATCH) revert TooMany();
        Account storage a = _get(id);
        for (uint256 i = 0; i < indexes.length; i++) _release(a, id, indexes[i]);
        _allowTotals(a); // once, after the loop: the totals in between would tell what each payment gave back
    }

    /// @notice The owner cancels a payment that has not been released yet (also after the hold time, also while
    /// paused). The held part goes back to the budget. The period spend is not given back.
    function veto(uint256 id, uint256 index) external nonReentrant {
        Account storage a = _owned(id);
        Payment storage p = payments[id][index];
        if (p.status != HoldStatus.Pending) revert NotPending();
        p.status = HoldStatus.Vetoed;
        _giveBack(a, p.held);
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

    /// `unheld` counts only while `window` is not 0 and block.timestamp / window equals `index`. Otherwise nothing has
    /// gone out without waiting in the current window yet.
    function holdWindow(uint256 id) external view returns (euint64 unheld, uint32 window, uint64 index) {
        Account storage a = _accounts[id];
        return (a.unheld, a.holdWindow, a.holdWindowIndex);
    }

    function refusals(uint256 id) external view returns (euint64 count, euint64 limit) {
        Account storage a = _accounts[id];
        return (a.refused, a.refusalLimit);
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
        // The pool always covers a held amount: it left the account balance at pay time and stayed here. A token with
        // extra rules (a freeze, a holding limit) may still move less.
        _giveBack(a, FHE.sub(p.held, _send(p.vendor, p.held)));
        emit Released(id, index);
    }

    /// Puts `back` (all or part of a held amount, possibly 0) on the balance again and takes it off the spent total.
    /// The caller grants the new totals.
    function _giveBack(Account storage a, euint64 back) internal {
        a.balance = FHE.add(a.balance, back);
        // Cannot wrap: pay added at least this much. At the maximum the real figure is unknown, so it stays there.
        a.spent = FHE.select(FHE.eq(a.spent, type(uint64).max), a.spent, FHE.sub(a.spent, back));
    }

    /// Sends `amount` from this contract and returns what actually moved (ERC-7984 may move less).
    function _send(address to, euint64 amount) internal returns (euint64 sent) {
        FHE.allowTransient(amount, address(token));
        sent = token.confidentialTransfer(to, amount);
        if (!FHE.isAllowed(sent, address(token))) revert NotTokenHandle();
    }

    /// The amount if it passes every limit of the account and the agent is not locked out, otherwise 0.
    function _approve(Account storage a, euint64 amt) internal returns (euint64) {
        ebool ok = FHE.le(amt, a.balance);
        if (FHE.isInitialized(a.perTxCap)) ok = FHE.and(ok, FHE.le(amt, a.perTxCap));
        if (FHE.isInitialized(a.periodCap)) {
            _rollPeriod(a);
            // What is left this period = cap - min(cap, spent): 0, not a wrap, if the owner lowered the cap below
            // what is already spent. Comparing against it also avoids the wrap of spent + amt.
            ok = FHE.and(ok, FHE.le(amt, FHE.sub(a.periodCap, FHE.min(a.periodCap, a.periodSpent))));
        }
        if (FHE.isInitialized(a.refusalLimit)) {
            ok = FHE.and(ok, FHE.lt(a.refused, a.refusalLimit));
            a.refused = FHE.add(a.refused, FHE.asEuint64(FHE.not(ok))); // cannot wrap: one per transaction
            FHE.allowThis(a.refused);
            FHE.allow(a.refused, a.owner);
        }
        return FHE.select(ok, amt, FHE.asEuint64(0));
    }

    /// The amount if it may go out without waiting, otherwise 0.
    function _withoutHold(Account storage a, euint64 amt) internal returns (euint64 instant) {
        if (a.holdWindow == 0) return FHE.select(FHE.le(amt, a.holdThreshold), amt, FHE.asEuint64(0));
        uint64 index = uint64(block.timestamp / a.holdWindow);
        if (index != a.holdWindowIndex) {
            a.holdWindowIndex = index;
            a.unheld = FHE.asEuint64(0);
        }
        // `unheld` never exceeds the threshold it was counted under, and a new threshold restarts it: no wrap.
        instant = FHE.select(FHE.le(amt, FHE.sub(a.holdThreshold, a.unheld)), amt, FHE.asEuint64(0));
        a.unheld = FHE.add(a.unheld, instant);
        FHE.allowThis(a.unheld);
        FHE.allow(a.unheld, a.owner); // not the agent: it would tell which side of the threshold a payment is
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
