// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {Jobs} from "../src/Jobs.sol";
import {LocalUSD} from "./LocalUSD.sol";

interface Clock {
    function prank(address) external;
    function warp(uint256) external;
    function expectRevert() external;
    function chainId(uint256) external;
}

contract LocalTest {
    Clock constant vm = Clock(address(uint160(uint256(keccak256("hevm cheat code")))));
    Jobs j;
    LocalUSD t;
    address a = address(11);
    address s = address(12);
    address fee = address(13);
    address judge = address(14);

    function setUp() public {
        vm.warp(60 days);
        t = new LocalUSD();
        j = new Jobs(address(t), fee, judge);
        require(!j.open());
        vm.prank(fee);
        j.invite(address(this), true);
        vm.prank(fee);
        j.invite(a, true);
        vm.prank(fee);
        j.invite(s, true);
        vm.prank(fee);
        j.setOpen(true);
        t.approve(address(j), 500e6);
        j.deposit(500e6);
        configure();
        j.allowSeller(a, s, true);
    }

    function configure() internal {
        j.configure(a, 50e6, 60e6, 70e6, block.timestamp + 10 days);
    }

    function hire(uint256 ref, uint256 n) internal returns (bytes32) {
        vm.prank(a);
        return j.hire(address(this), bytes32(ref), s, n, "terms", block.timestamp + 2 days);
    }

    function deliver(bytes32 id) internal {
        vm.prank(s);
        j.deliver(id, "proof");
    }

    function testFuzzSettlement(uint96 seed) public {
        uint256 n = 10e6 + seed % 40000001;
        bytes32 id = hire(1, n);
        deliver(id);
        vm.prank(a);
        j.approve(id);
        vm.expectRevert();
        j.approve(id);
        require(
            j.balance(s) == n - n * 3 / 100 && j.balance(fee) == n * 3 / 100 && j.balance(address(this)) == 500e6 - n
        );
        vm.prank(s);
        j.withdraw(n - n * 3 / 100);
        require(t.balanceOf(s) == n - n * 3 / 100);
    }

    function testRevocation() public {
        bytes32 id = hire(1, 20e6);
        deliver(id);
        j.revoke(a);
        vm.expectRevert();
        hire(2, 10e6);
        configure();
        vm.expectRevert();
        hire(2, 10e6);
        j.allowSeller(a, s, true);
        vm.expectRevert();
        vm.prank(a);
        j.approve(id);
        j.approve(id);
    }

    function testLimits() public {
        vm.expectRevert();
        hire(1, 51e6);
        hire(1, 50e6);
        vm.expectRevert();
        hire(1, 10e6);
        vm.expectRevert();
        hire(2, 11e6);
        vm.warp(61 days);
        vm.expectRevert();
        hire(2, 21e6);
        hire(2, 20e6);
    }

    function testTimeout() public {
        bytes32 x = hire(1, 20e6);
        bytes32 y = hire(2, 20e6);
        deliver(y);
        vm.warp(64 days);
        j.expire(x);
        j.expire(y);
        require(j.balance(address(this)) == 480e6);
        vm.warp(79 days);
        j.expire(y);
        require(j.balance(address(this)) == 500e6);
    }

    function testDispute() public {
        bytes32 x = hire(1, 20e6);
        deliver(x);
        j.dispute(x);
        vm.expectRevert();
        j.resolve(x, true);
        vm.prank(judge);
        j.resolve(x, false);
        require(j.balance(address(this)) == 500e6);
    }

    function testPermissions() public {
        bytes32 x = hire(1, 20e6);
        vm.expectRevert();
        j.deliver(x, "proof");
        vm.expectRevert();
        vm.prank(a);
        j.withdraw(1);
        deliver(x);
        j.allowSeller(a, s, false);
        vm.expectRevert();
        vm.prank(a);
        j.approve(x);
        vm.expectRevert();
        vm.prank(s);
        j.approve(x);
    }

    function testControls() public {
        vm.expectRevert();
        j.invite(s, false);
        vm.prank(fee);
        j.invite(s, false);
        vm.expectRevert();
        hire(1, 10e6);
        vm.prank(fee);
        j.invite(s, true);
        bytes32 x = hire(1, 10e6);
        deliver(x);
        vm.prank(judge);
        j.setOpen(false);
        vm.expectRevert();
        vm.prank(judge);
        j.setOpen(true);
        vm.expectRevert();
        hire(2, 10e6);
        vm.expectRevert();
        vm.prank(a);
        j.approve(x);
        t.approve(address(j), 10e6);
        vm.expectRevert();
        j.deposit(10e6);
        j.approve(x);
        j.withdraw(490e6);
        require(j.balance(address(this)) == 0);
    }

    function testWrongBaseConfigurationRejected() public {
        vm.chainId(8453);
        vm.expectRevert();
        new Jobs(address(t), fee, judge);
    }
}
