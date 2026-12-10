// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

interface ICanary {
    function curveId() external view returns (bytes32);
    function alive() external view returns (bool);
    function diedAt() external view returns (uint64);
    function bounty() external view returns (uint256);
}

interface ILifeboat {
    function exists(uint256 id) external view returns (bool);
    function deposit(uint256 id, address token, uint256 amount) external;
    function depositETH(uint256 id) external payable;
}

/// @notice transfer / transferFrom that accept tokens returning nothing and revert on `false` or a revert.
library SafeTransfer {
    error TransferFailed();

    function safeTransfer(IERC20 t, address to, uint256 amount) internal {
        (bool ok, bytes memory r) = address(t).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (!ok || (r.length != 0 && !abi.decode(r, (bool)))) revert TransferFailed();
    }

    function safeTransferFrom(IERC20 t, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory r) = address(t).call(abi.encodeCall(IERC20.transferFrom, (from, to, amount)));
        if (!ok || (r.length != 0 && !abi.decode(r, (bool)))) revert TransferFailed();
    }

    function safeApprove(IERC20 t, address spender, uint256 amount) internal {
        (bool ok, bytes memory r) = address(t).call(abi.encodeCall(IERC20.approve, (spender, amount)));
        if (!ok || (r.length != 0 && !abi.decode(r, (bool)))) revert TransferFailed();
    }
}
