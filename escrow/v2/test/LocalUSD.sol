// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

contract LocalUSD {
    uint8 public constant decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor() {
        require(block.chainid == 31337);
        balanceOf[msg.sender] = 1000e6;
    }

    function approve(address target, uint256 n) external returns (bool) {
        allowance[msg.sender][target] = n;
        return true;
    }

    function transfer(address to, uint256 n) external returns (bool) {
        balanceOf[msg.sender] -= n;
        balanceOf[to] += n;
        return true;
    }

    function transferFrom(address from, address to, uint256 n) external returns (bool) {
        allowance[from][msg.sender] -= n;
        balanceOf[from] -= n;
        balanceOf[to] += n;
        return true;
    }
}
