// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {JobsV2} from "../src/JobsV2.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

interface TestVm {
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
        address admin = address(0xC003);
        JobsV2 j = JobsV2(
            address(
                new ERC1967Proxy(
                    address(new JobsV2()), abi.encodeCall(JobsV2.initialize, (address(u), fee, judge, admin))
                )
            )
        );
        require(!j.open() && j.owner() == admin);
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
        bytes32 id = j.hire(address(this), "fork", seller, 2e6, "terms", block.timestamp + 2 days, 1, 1);
        vm.prank(seller);
        j.deliver(id, "delivered");
        vm.prank(agent);
        j.approve(id);
        uint256 beforeSeller = u.balanceOf(seller);
        vm.prank(seller);
        j.withdraw(1940000);
        require(
            u.balanceOf(seller) == beforeSeller + 1940000 && j.balance(fee) == 60000 && u.balanceOf(address(j)) == 60000
        );
    }
}
