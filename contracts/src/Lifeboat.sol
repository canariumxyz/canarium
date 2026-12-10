// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {WotsVerifier} from "./WotsVerifier.sol";
import {IERC20, SafeTransfer} from "./Interfaces.sol";

/// @title Lifeboat
/// @notice A balance that only a hash-based key can move. A lifeboat is a Merkle root over 64 WOTS+ one-time public keys
/// (the WOTS+ scheme of ONCE's WotsVerifier: keccak256, w = 16, 67 chains). Cover payouts and canary bounties are paid
/// INTO a lifeboat; anyone can also deposit to evacuate funds. Nothing leaves except with a one-time WOTS+ signature over
/// the exact (token, amount, destination). The address that registered the lifeboat has no power over it afterwards,
/// so a broken ECDSA key cannot redirect what is inside.
contract Lifeboat {
    using SafeTransfer for IERC20;

    uint256 public constant HEIGHT = 6;
    uint256 public constant LEAVES = 64;
    address public constant ETH = address(0);
    bytes32 public constant RELEASE_TAG = keccak256("canarium-lifeboat-release-v1");
    bytes32 public constant EVACUATE_TAG = keccak256("canarium-lifeboat-evacuate-v1");

    struct Boat {
        bytes32 root;
        bytes32 pubSeed;
        uint64 usedMask; // bit l set = leaf l has signed (each one-time key signs once)
        uint64 createdAt;
    }

    uint256 public count;
    mapping(uint256 => Boat) public boats;
    mapping(uint256 => mapping(address => uint256)) public balanceOf; // lifeboat => token (0 = ETH) => amount
    uint256 private locked = 1;

    event Registered(uint256 indexed id, bytes32 root, bytes32 pubSeed, address indexed by);
    event Deposited(uint256 indexed id, address indexed token, uint256 amount, address indexed from);
    event Released(uint256 indexed id, address indexed token, uint256 amount, address indexed to, uint256 leaf);
    event Evacuated(uint256 indexed id, address indexed to, uint256 leaf, uint256 tokens);

    error UnknownLifeboat();
    error BadRoot();
    error LeafUsed();
    error LeafOutOfRange();
    error BadSignature();
    error Insufficient();
    error PayFailed();
    error Reentrancy();
    error ZeroAmount();

    modifier nonReentrant() {
        if (locked != 1) revert Reentrancy();
        locked = 2;
        _;
        locked = 1;
    }

    function register(bytes32 root, bytes32 pubSeed) external returns (uint256 id) {
        if (root == bytes32(0)) revert BadRoot();
        id = ++count;
        boats[id] = Boat(root, pubSeed, 0, uint64(block.timestamp));
        emit Registered(id, root, pubSeed, msg.sender);
    }

    function exists(uint256 id) public view returns (bool) {
        return boats[id].root != bytes32(0);
    }

    function deposit(uint256 id, address token, uint256 amount) external nonReentrant {
        if (!exists(id)) revert UnknownLifeboat();
        if (amount == 0) revert ZeroAmount();
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        balanceOf[id][token] += amount;
        emit Deposited(id, token, amount, msg.sender);
    }

    function depositETH(uint256 id) external payable {
        if (!exists(id)) revert UnknownLifeboat();
        if (msg.value == 0) revert ZeroAmount();
        balanceOf[id][ETH] += msg.value;
        emit Deposited(id, ETH, msg.value, msg.sender);
    }

    function releaseDigest(uint256 id, uint256 leaf, address token, uint256 amount, address to) public view returns (bytes32) {
        return keccak256(abi.encode(RELEASE_TAG, block.chainid, address(this), id, leaf, token, amount, to));
    }

    function evacuateDigest(uint256 id, uint256 leaf, address[] calldata tokens, address to) public view returns (bytes32) {
        return keccak256(abi.encode(EVACUATE_TAG, block.chainid, address(this), id, leaf, keccak256(abi.encode(tokens)), to));
    }

    function leafUsed(uint256 id, uint256 leaf) external view returns (bool) {
        return leaf < LEAVES && (boats[id].usedMask >> leaf) & 1 == 1;
    }

    /// @notice Move `amount` of `token` out of lifeboat `id` to `to`, authorised by one-time key `leaf`.
    function release(
        uint256 id,
        address token,
        uint256 amount,
        address to,
        uint256 leaf,
        bytes32[67] calldata sig,
        bytes32[6] calldata path
    ) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _consume(id, leaf, releaseDigest(id, leaf, token, amount, to), sig, path);
        uint256 bal = balanceOf[id][token];
        if (bal < amount) revert Insufficient();
        balanceOf[id][token] = bal - amount;
        _pay(token, to, amount);
        emit Released(id, token, amount, to, leaf);
    }

    /// @notice Move the WHOLE balance of each listed token out of lifeboat `id` to `to` with one signature.
    function evacuate(
        uint256 id,
        address[] calldata tokens,
        address to,
        uint256 leaf,
        bytes32[67] calldata sig,
        bytes32[6] calldata path
    ) external nonReentrant {
        _consume(id, leaf, evacuateDigest(id, leaf, tokens, to), sig, path);
        for (uint256 i; i < tokens.length; ++i) {
            uint256 bal = balanceOf[id][tokens[i]];
            if (bal == 0) continue;
            balanceOf[id][tokens[i]] = 0;
            _pay(tokens[i], to, bal);
            emit Released(id, tokens[i], bal, to, leaf);
        }
        emit Evacuated(id, to, leaf, tokens.length);
    }

    function _consume(uint256 id, uint256 leaf, bytes32 msgHash, bytes32[67] calldata sig, bytes32[6] calldata path) private {
        Boat storage b = boats[id];
        if (b.root == bytes32(0)) revert UnknownLifeboat();
        if (leaf >= LEAVES) revert LeafOutOfRange();
        if ((b.usedMask >> leaf) & 1 == 1) revert LeafUsed();
        bytes32 node = WotsVerifier.leafFromSig(msgHash, sig, b.pubSeed, leaf);
        for (uint256 k; k < HEIGHT; ++k) {
            node = (leaf >> k) & 1 == 0 ? keccak256(abi.encodePacked(node, path[k])) : keccak256(abi.encodePacked(path[k], node));
        }
        if (node != b.root) revert BadSignature();
        b.usedMask |= uint64(1 << leaf);
    }

    function _pay(address token, address to, uint256 amount) private {
        if (token == ETH) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert PayFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
