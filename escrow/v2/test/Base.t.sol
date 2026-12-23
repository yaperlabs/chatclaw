// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {JobsV2} from "../src/JobsV2.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

interface TestVm {
    function expectRevert(bytes calldata) external;
    function warp(uint256) external;
    function prank(address) external;
    function skip(bool) external;
    function envOr(string calldata, bool) external returns (bool);
    function createSelectFork(string calldata) external returns (uint256);
}

interface USD {
    function masterMinter() external view returns (address);
    function configureMinter(address, uint256) external returns (bool);
    function mint(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
}

contract BaseTest {
    TestVm constant vm = TestVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function testBaseForkTwoDollarSettlement() external {
        vm.skip(!vm.envOr("RUN_BASE_FORK", false));
        vm.createSelectFork("https://base-rpc.publicnode.com");
        require(block.chainid == 8453);
        USD u = USD(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
        address fee = 0x373DFbdE11EB02B1605bC7eB1E25a6bb7Abd38b2;
        address judge = 0xF7A27e282EF3817905A59411663d8931A187f604;
        address agent = address(0xA001);
        address seller = address(0xB002);
        address admin = fee;
        JobsV2 j = JobsV2(0x371C8E49C3Fc999ae966FdBbdc584b841FCff3b6);
        require(j.owner() == fee && !j.open() && j.activeJobs() == 0 && j.arbiter() == judge);
        {
            address next = 0xd99b3464EEE93C319993C5f40244985cE33C125c;
            require(next.codehash == 0xa05fd7ab12b86b58605261d36cb4811e74faa1e0d3999c6e1939fa3e613eb19a);
            bytes memory callData = abi.encodeCall(j.upgradeToAndCall, (next, ""));
            require(j.pendingUpgrade() == keccak256(abi.encode(next.codehash, callData)), "proposal mismatch");
            uint256 ready = j.readyAt();
            require(ready == 1798054845 && block.timestamp <= ready + 7 days, "unexpected window");
            vm.warp(ready - 1);
            vm.expectRevert(bytes("delay"));
            vm.prank(admin);
            j.upgradeToAndCall(next, "");
            vm.warp(ready);
            vm.prank(admin);
            j.upgradeToAndCall(next, "");
            require(j.pendingUpgrade() == bytes32(0) && j.readyAt() == 0);
        }
        require(j.owner() == fee && !j.open() && j.reviewFor(2e6) == 12 hours);
        vm.prank(u.masterMinter());
        require(u.configureMinter(address(this), 2e6));
        require(u.mint(address(this), 2e6));
        vm.prank(admin);
        j.invite(address(this), true);
        vm.prank(admin);
        j.invite(agent, true);
        vm.prank(admin);
        j.invite(seller, true);
        vm.prank(admin);
        j.setOpen(true);
        require(u.approve(address(j), 2e6));
        j.deposit(2e6);
        require(u.allowance(address(this), address(j)) == 0);
        j.configure(agent, 2e6, 2e6, 2e6, block.timestamp + 5 days);
        j.allowSeller(agent, seller, true);
        vm.prank(agent);
        bytes32 id = j.hire(address(this), "fork", seller, 2e6, "terms", block.timestamp + 2 days, 2, 1);
        vm.prank(seller);
        j.deliver(id, abi.encode("delivered"), false);
        vm.warp(block.timestamp + 12 hours + 1);
        (bool due, bytes memory data) = j.checkUpkeep("");
        require(due);
        j.performUpkeep(data);
        uint256 beforeSeller = u.balanceOf(seller);
        vm.prank(seller);
        j.withdraw(1940000);
        require(
            u.balanceOf(seller) == beforeSeller + 1940000 && j.balance(fee) == 60000 && u.balanceOf(address(j)) == 60000
        );
    }
}
