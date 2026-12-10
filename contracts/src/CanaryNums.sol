// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title CanaryNums
/// @notice The public points the canaries are locked to. Each one comes from a public seed string by try-and-increment:
///   for counter = 0, 1, ...: x = keccak256(seed ++ uint32be(counter)) mod p; if x^3 + a*x + b is a square, y = its even root.
/// Nobody picked the point, so nobody knows its discrete log. Reproduce with `node scripts/nums.mjs --check`;
/// `test/Nums.t.sol` recomputes every point on chain (modexp) and compares it with these constants and with the script.
library CanaryNums {
    string internal constant SECP256K1_SEED = "canarium/secp256k1/v1";
    uint256 internal constant SECP256K1_COUNTER = 0;
    uint256 internal constant SECP256K1_X = 0xaeb3ec2f759083ff53f08d1fd620b81fd09562f4ad0696ba9ab7767b77de405d;
    uint256 internal constant SECP256K1_Y = 0xf7d3bd44c608a248c551ac7f6a69713da4ddfd00ec8922637f323e46aeb648a8;
    /// keccak256(x ++ y)[12:]: the Ethereum address of the point. A signature recovering to it needs the discrete log.
    address internal constant SECP256K1_ADDRESS = 0x775ee2AE48faD572Ef693863d0E8ea49391561c1;

    string internal constant BN254_SEED = "canarium/bn254/v1";
    uint256 internal constant BN254_COUNTER = 0;
    uint256 internal constant BN254_X = 0x13cfdede55d5652673966663b49225d264c51e8232c5bd4d38dfa123d22d86a1;
    uint256 internal constant BN254_Y = 0x275896ef67aa1d13865509faa254dde6a994db5fa79df7234a5b582dbb2553fc;

    string internal constant P256_SEED = "canarium/p256/v1";
    uint256 internal constant P256_COUNTER = 0;
    uint256 internal constant P256_X = 0xce40573633f9d03178a5e188d1aa0b473799b46b73df9b2a60b177eb1bdde7cf;
    uint256 internal constant P256_Y = 0xb7c7e123ed8c75868b5bcf7dfff61d8a4ad3b3b289fe8dd8b9e4d54d981f7944;
}
