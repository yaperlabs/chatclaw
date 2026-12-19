// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {JobsV2 as Jobs} from "../src/JobsV2.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

contract Next is Jobs {
    function marker() external pure returns (uint256) {
        return 3;
    }
}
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
        j = Jobs(
            address(
                new ERC1967Proxy(address(new Jobs()), abi.encodeCall(Jobs.initialize, (address(t), fee, judge, fee)))
            )
        );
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
        return j.hire(address(this), bytes32(ref), s, n, "terms", block.timestamp + 2 days, 1, 1);
    }

    function deliver(bytes32 id) internal {
        vm.prank(s);
        j.deliver(id, abi.encode("proof"), false);
    }

    function testFuzzSettlement(uint96 seed) public {
        uint256 n = 100000 + seed % 49900001;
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

    function testExactBoundaryAndSnapshot() public {
        require(
            j.reviewFor(9999999) == 12 hours && j.reviewFor(10e6) == 24 hours && j.reviewFor(49999999) == 24 hours
                && j.reviewFor(50e6) == 72 hours
        );
        bytes32 x = hire(1, 2e6);
        bytes32 y = hire(2, 2e6);
        vm.prank(fee);
        j.setWindows(1 hours, 2 hours, 3 hours);
        require(j.reviewFor(2e6) == 1 hours);
        deliver(x);
        deliver(y);
        vm.warp(60 days + 12 hours);
        vm.expectRevert();
        j.expire(x);
        j.dispute(y);
        vm.warp(60 days + 12 hours + 1);
        vm.expectRevert();
        j.dispute(x);
        (bool due, bytes memory data) = j.checkUpkeep("");
        require(due);
        j.performUpkeep(data);
        vm.expectRevert();
        j.performUpkeep(data);
        (due,) = j.checkUpkeep("");
        require(!due && j.activeJobs() == 1);
        vm.prank(judge);
        j.resolve(y, true);
        require(j.balance(s) == 3880000);
    }

    function testOneRevision() public {
        bytes32 y = hire(1, 2e6);
        deliver(y);
        vm.expectRevert();
        j.requestRevision(y, "reason");
        vm.prank(a);
        bytes32 x = j.hireWithRevision(address(this), "new", s, 2e6, "terms", 62 days, 1, 1);
        vm.expectRevert();
        vm.prank(s);
        j.deliver(x, "", true);
        vm.expectRevert();
        deliver(x);
        vm.prank(s);
        j.deliver(x, abi.encode("proof"), true);
        j.requestRevision(x, "reason");
        vm.expectRevert();
        deliver(x);
        vm.prank(s);
        j.deliver(x, abi.encode("new"), false);
        vm.expectRevert();
        j.requestRevision(x, "reason");
        j.approve(x);
    }

    function testAbuseRequiresArbiter() public {
        for (uint256 i = 1; i <= 2; i++) {
            bytes32 x = hire(i, 2e6);
            deliver(x);
            j.dispute(x);
            vm.expectRevert();
            j.resolveAbuse(x, true, a);
            vm.prank(judge);
            j.resolveAbuse(x, true, a);
        }
        require(!j.invited(a) && j.confirmedAbuses(a) == 2);
    }

    function testTimeout() public {
        bytes32 x = hire(1, 20e6);
        bytes32 y = hire(2, 20e6);
        deliver(y);
        vm.warp(64 days);
        j.expire(x);
        j.expire(y);
        require(j.balance(address(this)) == 480e6);
        vm.expectRevert();
        j.expire(y);
        require(j.balance(s) == 19400000 && j.balance(fee) == 600000);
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
        j.deliver(x, abi.encode("proof"), false);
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

    function testUpgradeWithTwoDollarOrder() public {
        bytes32 id = hire(1, 2e6);
        deliver(id);
        Next n = new Next();
        Next other = new Next();
        vm.expectRevert();
        j.schedule(address(n), "");
        vm.prank(fee);
        j.schedule(address(n), "");
        require(!j.open());
        vm.expectRevert();
        vm.prank(fee);
        j.setOpen(true);
        j.withdraw(498e6);
        vm.warp(62 days - 1);
        vm.expectRevert();
        vm.prank(fee);
        j.upgradeToAndCall(address(n), "");
        vm.warp(62 days);
        require(j.activeJobs() == 1);
        vm.expectRevert();
        vm.prank(fee);
        j.upgradeToAndCall(address(n), "");
        j.expire(id);
        require(j.activeJobs() == 0);
        vm.expectRevert();
        j.upgradeToAndCall(address(n), "");
        vm.expectRevert();
        vm.prank(fee);
        j.upgradeToAndCall(address(other), "");
        vm.expectRevert();
        vm.prank(fee);
        j.upgradeToAndCall(address(n), abi.encodeCall(Next.marker, ()));
        vm.prank(fee);
        j.upgradeToAndCall(address(n), "");
        require(Next(address(j)).marker() == 3 && j.revision() == 2 && j.pendingUpgrade() == 0 && j.owner() == fee);
        vm.prank(s);
        j.withdraw(1940000);
        require(t.balanceOf(s) == 1940000 && j.balance(fee) == 60000 && t.balanceOf(address(j)) == 60000);
    }

    function testSettingsAndMicrojobs() public {
        vm.expectRevert();
        hire(1, 99999);
        bytes32 first = hire(1, 100000);
        Jobs.Settings memory next = Jobs.Settings(10000, 2e6, 500, 1 hours, 2 days);
        vm.expectRevert();
        j.setSettings(next);
        vm.prank(fee);
        j.setSettings(next);
        vm.expectRevert();
        hire(2, 2e6);
        vm.expectRevert();
        vm.prank(a);
        j.hire(address(this), "2", s, 2000001, "terms", 62 days, 2, 1);
        vm.prank(a);
        bytes32 second = j.hire(address(this), "2", s, 10000, "terms", 62 days, 2, 1);
        deliver(first);
        deliver(second);
        vm.warp(60 days + 2 hours);
        j.approve(first);
        vm.expectRevert();
        j.approve(second);
        j.expire(second);

        require(j.balance(fee) == 3500 && j.balance(s) == 106500);
        next.feeBps = 1001;
        vm.expectRevert();
        vm.prank(fee);
        j.setSettings(next);
    }

    function testTwoDollarCapAndRefund() public {
        j.configure(a, 2e6, 2e6, 2e6, 70 days);
        j.allowSeller(a, s, true);
        vm.expectRevert();
        hire(1, 2e6);
        vm.prank(a);
        bytes32 id = j.hire(address(this), "1", s, 2e6, "terms", 62 days, 1, 2);
        vm.prank(judge);
        j.setOpen(false);
        vm.warp(63 days);
        j.expire(id);
        require(j.balance(address(this)) == 500e6 && j.balance(fee) == 0);
    }

    function testInitializationAndHandover() public {
        Jobs impl = new Jobs();
        vm.expectRevert();
        impl.initialize(address(t), fee, judge, fee);
        vm.expectRevert();
        j.initialize(address(t), fee, judge, fee);
        vm.prank(fee);
        j.schedule(address(impl), "");
        vm.prank(fee);
        j.transferOwnership(address(99));
        vm.prank(address(99));
        j.acceptOwnership();
        require(j.pendingUpgrade() == 0);
        vm.expectRevert();
        vm.prank(fee);
        j.setOpen(true);
        vm.prank(address(99));
        j.setOpen(true);
    }

    function testCancelAndExpiry() public {
        Next n = new Next();
        vm.prank(fee);
        j.schedule(address(n), "");
        vm.warp(70 days);
        vm.expectRevert();
        vm.prank(fee);
        j.upgradeToAndCall(address(n), "");
        vm.prank(fee);
        j.cancel();
        vm.prank(fee);
        j.setOpen(true);
        require(j.open() && j.readyAt() == 0);
    }

    function testWrongBaseConfigurationRejected() public {
        Jobs impl = new Jobs();
        vm.chainId(8453);
        vm.expectRevert();
        new ERC1967Proxy(address(impl), abi.encodeCall(Jobs.initialize, (address(t), fee, judge, fee)));
    }
}
