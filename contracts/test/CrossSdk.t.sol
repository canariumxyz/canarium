// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {World, BoatKeys} from "./Helpers.sol";

/// The browser/Node SDK (sdk/src/lifeboat.ts) and the contract agree: a root built by the SDK registers, and a release
/// signed by the SDK verifies on chain. Also: the SDK root equals the Solidity reference root for the same seed.
contract CrossSdkTest is World {
    function ffi(string[] memory args) internal returns (bytes memory) {
        string[] memory cmd = new string[](args.length + 2);
        cmd[0] = "node";
        cmd[1] = "../sdk/bin/ffi.mjs";
        for (uint256 i; i < args.length; ++i) cmd[i + 2] = args[i];
        return vm.ffi(cmd);
    }

    function test_sdkKeysAndSignaturesWorkOnChain() public {
        setUpWorld();
        bytes32 seed = keccak256("cross sdk seed");
        string[] memory a = new string[](2);
        a[0] = "boat";
        a[1] = vm.toString(seed);
        (bytes32 root, bytes32 pubSeed) = abi.decode(ffi(a), (bytes32, bytes32));
        assertEq(root, BoatKeys.build(seed, BoatKeys.range(64)).root, "SDK root != Solidity reference root");
        uint256 id = boats.register(root, pubSeed);
        usdg.mint(address(this), 100 * U);
        usdg.approve(address(boats), type(uint256).max);
        boats.deposit(id, address(usdg), 100 * U);
        address dest = makeAddr("dest");
        string[] memory r = new string[](9);
        r[0] = "release";
        r[1] = vm.toString(seed);
        r[2] = vm.toString(address(boats));
        r[3] = vm.toString(id);
        r[4] = "37";
        r[5] = vm.toString(address(usdg));
        r[6] = vm.toString(uint256(60 * U));
        r[7] = vm.toString(dest);
        r[8] = vm.toString(block.chainid);
        (bytes32[67] memory sig, bytes32[6] memory path) = abi.decode(ffi(r), (bytes32[67], bytes32[6]));
        boats.release(id, address(usdg), 60 * U, dest, 37, sig, path);
        assertEq(usdg.balanceOf(dest), 60 * U);
    }
}
