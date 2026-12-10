// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ILifeboat} from "./Interfaces.sol";

/// @title CanaryBase
/// @notice A bounty locked to a public point whose private key nobody holds. Only someone who can solve the discrete log
/// on that curve can claim it, so a claim is on-chain proof the curve is broken. Anyone can top the bounty up; nobody can
/// take it out except a valid claim. No owner, no admin, no upgrade.
abstract contract CanaryBase {
    bytes32 public immutable curveId;
    uint64 public immutable aliveSince;
    ILifeboat public immutable lifeboat;

    uint64 public diedAt; // 0 while alive
    uint64 public diedAtBlock;
    address public claimer;
    uint256 public paidOut;
    uint256 private locked = 1;

    event ToppedUp(address indexed from, uint256 amount, uint256 bounty);
    event CanaryDied(bytes32 indexed curve, address indexed claimer, uint256 blockNumber, uint256 bounty, address payTo, uint256 lifeboatId);

    error Dead();
    error BadProof();
    error NoDestination();
    error PayFailed();
    error Reentrancy();

    constructor(bytes32 curveId_, ILifeboat lifeboat_) {
        curveId = curveId_;
        aliveSince = uint64(block.timestamp);
        lifeboat = lifeboat_;
    }

    receive() external payable {
        _topUp();
    }

    function topUp() external payable {
        _topUp();
    }

    function alive() external view returns (bool) {
        return diedAt == 0;
    }

    /// @notice The whole ETH balance is the bounty.
    function bounty() external view returns (uint256) {
        return address(this).balance;
    }

    function _topUp() private {
        if (diedAt != 0) revert Dead();
        emit ToppedUp(msg.sender, msg.value, address(this).balance);
    }

    /// @dev Marks the canary dead and pays the whole bounty: into lifeboat `lifeboatId` if non-zero, else to `payTo`.
    function _die(address payTo, uint256 lifeboatId) internal {
        if (locked != 1) revert Reentrancy();
        if (diedAt != 0) revert Dead();
        if (lifeboatId == 0 && payTo == address(0)) revert NoDestination();
        locked = 2;
        uint256 amount = address(this).balance;
        diedAt = uint64(block.timestamp);
        diedAtBlock = uint64(block.number);
        claimer = msg.sender;
        paidOut = amount;
        emit CanaryDied(curveId, msg.sender, block.number, amount, payTo, lifeboatId);
        if (amount != 0) {
            if (lifeboatId != 0) {
                lifeboat.depositETH{value: amount}(lifeboatId);
            } else {
                (bool ok,) = payTo.call{value: amount}("");
                if (!ok) revert PayFailed();
            }
        }
        locked = 1;
    }

    /// @notice The message a claimer signs: bound to this chain, this canary and the claimer's own address, so a claim
    /// copied out of the mempool by someone else does not verify for them.
    function claimDigest(address who) public view returns (bytes32) {
        return keccak256(abi.encodePacked("canarium-claim", block.chainid, address(this), who));
    }
}

/// @title Secp256k1Canary
/// @notice Dies to an ECDSA signature over `claimDigest(msg.sender)` that recovers to the NUMS address.
contract Secp256k1Canary is CanaryBase {
    address public immutable numsAddress;

    constructor(bytes32 curveId_, address numsAddress_, ILifeboat lifeboat_) CanaryBase(curveId_, lifeboat_) {
        numsAddress = numsAddress_;
    }

    function verify(address who, bytes calldata sig) public view returns (bool) {
        if (sig.length != 65) return false;
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        address got = ecrecover(claimDigest(who), v, r, s);
        return got != address(0) && got == numsAddress;
    }

    function claim(bytes calldata sig, address payTo, uint256 lifeboatId) external {
        if (!verify(msg.sender, sig)) revert BadProof();
        _die(payTo, lifeboatId);
    }
}

/// @title Bn254Canary
/// @notice Dies to the discrete log k of the NUMS point: ecMul(G1, k) == point, checked with precompile 0x07.
/// k itself is the proof, so it would be copied from the mempool: the claimer first commits keccak256(k, claimer) and
/// reveals at least COMMIT_DELAY later. Anyone who only learns k from the reveal cannot have an old enough commitment.
contract Bn254Canary is CanaryBase {
    uint256 public constant COMMIT_DELAY = 60; // seconds
    uint256 internal constant ORDER = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    uint256 public immutable pointX;
    uint256 public immutable pointY;
    mapping(bytes32 => uint64) public commits; // commitment => timestamp

    event Committed(bytes32 indexed commitment, uint256 at);

    error AlreadyCommitted();
    error NotCommitted();
    error TooEarly();

    constructor(bytes32 curveId_, uint256 x, uint256 y, ILifeboat lifeboat_) CanaryBase(curveId_, lifeboat_) {
        pointX = x;
        pointY = y;
    }

    function commitmentOf(uint256 k, address who) public pure returns (bytes32) {
        return keccak256(abi.encode(k, who));
    }

    function commit(bytes32 commitment) external {
        if (diedAt != 0) revert Dead();
        if (commits[commitment] != 0) revert AlreadyCommitted();
        commits[commitment] = uint64(block.timestamp);
        emit Committed(commitment, block.timestamp);
    }

    /// @notice True iff k * G1 equals the canary point.
    function isDiscreteLog(uint256 k) public view returns (bool) {
        if (k == 0 || k >= ORDER) return false;
        (bool ok, bytes memory out) = address(0x07).staticcall(abi.encode(uint256(1), uint256(2), k));
        if (!ok || out.length != 64) return false;
        (uint256 x, uint256 y) = abi.decode(out, (uint256, uint256));
        return x == pointX && y == pointY;
    }

    function reveal(uint256 k, address payTo, uint256 lifeboatId) external {
        uint64 t = commits[commitmentOf(k, msg.sender)];
        if (t == 0) revert NotCommitted();
        if (block.timestamp < t + COMMIT_DELAY) revert TooEarly();
        if (!isDiscreteLog(k)) revert BadProof();
        _die(payTo, lifeboatId);
    }
}

/// @title P256Canary
/// @notice Dies to a P-256 ECDSA signature over sha256(claim message) that the P-256 verify precompile (RIP-7212 /
/// EIP-7951, address 0x100) accepts for the NUMS public key. Bound to the claimer like the secp256k1 canary.
contract P256Canary is CanaryBase {
    address public immutable verifier;
    uint256 public immutable pointX;
    uint256 public immutable pointY;

    constructor(bytes32 curveId_, uint256 x, uint256 y, address verifier_, ILifeboat lifeboat_) CanaryBase(curveId_, lifeboat_) {
        pointX = x;
        pointY = y;
        verifier = verifier_;
    }

    function claimHash(address who) public view returns (bytes32) {
        return sha256(abi.encodePacked(claimDigest(who)));
    }

    function verify(address who, uint256 r, uint256 s) public view returns (bool) {
        (bool ok, bytes memory out) = verifier.staticcall(abi.encode(claimHash(who), r, s, pointX, pointY));
        return ok && out.length == 32 && abi.decode(out, (uint256)) == 1;
    }

    function claim(uint256 r, uint256 s, address payTo, uint256 lifeboatId) external {
        if (!verify(msg.sender, r, s)) revert BadProof();
        _die(payTo, lifeboatId);
    }
}

/// @title DemoCanary
/// @notice FORK RUN ONLY. A secp256k1 canary locked to an address whose private key is PUBLIC
/// (keccak256("canarium/demo/known-key/fork-only")), so the fork run can show what a death looks like. It is never part of
/// the live canary set and the site labels everything it touches "fork run (simulated death)".
contract DemoCanary is Secp256k1Canary {
    bool public constant DEMO = true;

    constructor(address knownKeyAddress, ILifeboat lifeboat_) Secp256k1Canary("demo-secp256k1", knownKeyAddress, lifeboat_) {}
}
