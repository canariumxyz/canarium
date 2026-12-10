// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {World, BoatKeys} from "./Helpers.sol";
import {Bn254Canary, P256Canary, Secp256k1Canary} from "../src/Canary.sol";
import {ILifeboat} from "../src/Interfaces.sol";
import {console} from "forge-std/console.sol";

/// Gas of every user action, measured around the external call (execution gas, no 21k base, no calldata).
/// Writes data/gas/forge-gas.json; scripts/gas-doc.mjs turns it (and the fork run's receipts) into docs/gas.md.
contract GasTest is World {
    string json = "gas";
    string out;

    function _log(string memory name, uint256 g) internal {
        console.log(string.concat("GAS ", name), g);
        out = vm.serializeUint(json, name, g);
    }

    uint256 boat;
    uint256 id;

    function test_gasPerAction() public {
        setUpWorld();
        vm.deal(address(this), 10 ether);
        _lifeboat();
        _cover();
        _canaries();
        vm.writeJson(out, "../data/gas/forge-gas.json");
    }

    function _lifeboat() internal {
        uint256 g;

        // lifeboat
        bytes32 seed = keccak256("gas seed");
        BoatKeys.Tree memory t = BoatKeys.build(seed, BoatKeys.range(2));
        g = gasleft();
        boat = boats.register(t.root, t.pubSeed);
        _log("lifeboat.register", g - gasleft());

        usdg.mint(address(this), 10_000 * U);
        usdg.approve(address(boats), type(uint256).max);
        g = gasleft();
        boats.deposit(boat, address(usdg), 1_000 * U);
        _log("lifeboat.deposit (USDG)", g - gasleft());
        g = gasleft();
        boats.depositETH{value: 1 ether}(boat);
        _log("lifeboat.depositETH", g - gasleft());

        address dest = makeAddr("dest");
        bytes32[67] memory sig = BoatKeys.sign(seed, 0, boats.releaseDigest(boat, 0, address(usdg), 400 * U, dest));
        bytes32[6] memory p0 = BoatKeys.path(t, 0);
        g = gasleft();
        boats.release(boat, address(usdg), 400 * U, dest, 0, sig, p0);
        _log("lifeboat.release (WOTS+ verify)", g - gasleft());

        address[] memory tokens = new address[](2);
        tokens[0] = address(usdg);
        tokens[1] = address(0);
        sig = BoatKeys.sign(seed, 1, boats.evacuateDigest(boat, 1, tokens, dest));
        bytes32[6] memory p1 = BoatKeys.path(t, 1);
        g = gasleft();
        boats.evacuate(boat, tokens, dest, 1, sig, p1);
        _log("lifeboat.evacuate (2 tokens)", g - gasleft());

    }

    function _cover() internal {
        uint256 g;
        boat = boats.register(keccak256("r2"), keccak256("s2"));
        vm.prank(uw1);
        g = gasleft();
        cover.deposit(0, 100_000 * U);
        _log("cover.deposit (first)", g - gasleft());
        vm.prank(uw2);
        g = gasleft();
        cover.deposit(0, 50_000 * U);
        _log("cover.deposit", g - gasleft());
        uint256 q = cover.quote(0, 1, 10_000 * U);
        vm.prank(buyer);
        g = gasleft();
        id = cover.buy(0, 1, 10_000 * U, boat, q);
        _log("cover.buy", g - gasleft());
        vm.prank(buyer);
        uint256 id2 = cover.buy(0, 0, 5_000 * U, boat, type(uint256).max);
        vm.warp(block.timestamp + 31 days);
        g = gasleft();
        cover.expire(id2);
        _log("cover.expire", g - gasleft());
        vm.prank(uw2);
        g = gasleft();
        cover.withdraw(0, 10_000 * U);
        _log("cover.withdraw", g - gasleft());

    }

    function _canaries() internal {
        uint256 g;
        g = gasleft();
        canA.topUp{value: 1 ether}();
        _log("canary.topUp", g - gasleft());
        bytes memory csig = claimSig(canA, KEY_A, claimer);
        vm.prank(claimer);
        g = gasleft();
        canA.claim(csig, address(0), boat);
        _log("canary.claim secp256k1 (into lifeboat)", g - gasleft());
        g = gasleft();
        cover.claim(id);
        _log("cover.claim (payout into lifeboat)", g - gasleft());

        (bool ok, bytes memory pt) = address(0x07).staticcall(abi.encode(uint256(1), uint256(2), uint256(0xC0FFEE)));
        require(ok);
        (uint256 x, uint256 y) = abi.decode(pt, (uint256, uint256));
        Bn254Canary bn = new Bn254Canary("bn", x, y, ILifeboat(address(boats)));
        bn.topUp{value: 1 ether}();
        bytes32 h = bn.commitmentOf(0xC0FFEE, claimer);
        vm.prank(claimer);
        g = gasleft();
        bn.commit(h);
        _log("canary.commit bn254", g - gasleft());
        vm.warp(block.timestamp + 60);
        vm.prank(claimer);
        g = gasleft();
        bn.reveal(0xC0FFEE, claimer, 0);
        _log("canary.reveal bn254 (ecMul)", g - gasleft());

        (uint256 px, uint256 py) = vm.publicKeyP256(0x5EC12E7);
        P256Canary pc = new P256Canary("p", px, py, address(0x100), ILifeboat(address(boats)));
        pc.topUp{value: 1 ether}();
        (bytes32 r, bytes32 s) = vm.signP256(0x5EC12E7, pc.claimHash(claimer));
        vm.prank(claimer);
        g = gasleft();
        pc.claim(uint256(r), uint256(s), claimer, 0);
        _log("canary.claim p256 (0x100)", g - gasleft());
    }
}
