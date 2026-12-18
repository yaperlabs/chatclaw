// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface Cash {
    function decimals() external view returns (uint8);
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
}

import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";

contract JobsV2 is UUPSUpgradeable, Ownable2StepUpgradeable {
    struct Settings {
        uint128 minimum;
        uint128 maximum;
        uint16 feeBps;
        uint32 review;
        uint32 arbitration;
    }
    Settings public settings;
    uint256 public revision;
    mapping(bytes32 => Settings) public agreed;
    event SettingsChanged(uint256 indexed revision, Settings settings);
    event TermsLocked(bytes32 indexed id, uint256 indexed revision);
    bytes32 public pendingUpgrade;
    uint256 public readyAt;
    event Scheduled(address indexed implementation, bytes32 runtimeHash, bytes data, uint256 readyAt);
    event Cancelled(bytes32 indexed proposal);

    function setSettings(Settings calldata next) external onlyOwner lock {
        _settings(next);
    }

    function _settings(Settings memory next) private {
        require(
            next.minimum >= 10000 && next.maximum >= next.minimum && next.maximum <= 1000000e6 && next.feeBps <= 1000,
            "pricing"
        );
        require(
            next.review >= 1 hours && next.review <= 30 days && next.arbitration >= 1 days
                && next.arbitration <= 60 days,
            "windows"
        );
        settings = next;
        emit SettingsChanged(++revision, next);
    }

    function schedule(address implementation, bytes calldata data) external onlyOwner lock {
        require(implementation.code.length > 0 && implementation != address(this) && pendingUpgrade == 0);
        readyAt = block.timestamp + 48 hours;
        pendingUpgrade = keccak256(
            abi.encode(implementation.codehash, abi.encodeCall(this.upgradeToAndCall, (implementation, data)))
        );
        open = false;
        emit Opened(false);
        emit Scheduled(implementation, implementation.codehash, data, readyAt);
    }

    function cancel() external onlyOwner lock {
        _clear();
    }

    function _clear() private {
        if (pendingUpgrade != 0) emit Cancelled(pendingUpgrade);
        delete pendingUpgrade;
        delete readyAt;
    }

    function _authorizeUpgrade(address target) internal override onlyOwner {
        require(
            activeJobs == 0 && !entered && !open && readyAt != 0 && block.timestamp >= readyAt
                && block.timestamp <= readyAt + 7 days,
            "delay"
        );
        require(pendingUpgrade == keccak256(abi.encode(target.codehash, msg.data)), "proposal");
        delete pendingUpgrade;
        delete readyAt;
        ++revision;
    }

    function _transferOwnership(address next) internal override {
        require(next != address(this) && next != address(token) && next != arbiter && next != address(0));
        _clear();
        super._transferOwnership(next);
    }

    function renounceOwnership() public pure override {
        revert("transfer instead");
    }

    constructor() {
        _disableInitializers();
    }

    Cash public token;
    address public treasury;
    address public arbiter;
    mapping(address => uint256) public balance;
    bool public open;
    mapping(address => bool) public invited;
    event Access(address indexed account, bool enabled);
    event Opened(bool enabled);

    function setOpen(bool enabled) external lock {
        require(msg.sender == owner() || (!enabled && msg.sender == arbiter));
        require(!enabled || pendingUpgrade == 0);
        open = enabled;
        emit Opened(enabled);
    }

    function invite(address account, bool enabled) external lock {
        require(
            msg.sender == owner() && account != address(0) && account != treasury && account != arbiter
                && account != address(this) && account != address(token)
        );
        invited[account] = enabled;
        emit Access(account, enabled);
    }

    struct Policy {
        uint256 perJob;
        uint256 daily;
        uint256 monthly;
        uint256 until;
        uint256 version;
    }
    mapping(address => mapping(address => Policy)) public policy;
    mapping(address => mapping(address => mapping(address => uint256))) public allowed;
    mapping(bytes32 => uint256) public spent;
    enum State {
        None,
        Funded,
        Delivered,
        Disputed,
        Paid,
        Refunded
    }

    struct Job {
        address owner;
        address agent;
        address seller;
        uint256 amount;
        uint256 deadline;
        uint256 version;
        bytes32 terms;
        bytes32 proof;
        State state;
    }
    mapping(bytes32 => Job) public jobs;
    event Changed(bytes32 indexed id, State state, uint256 deadline);
    event Hired(
        bytes32 indexed id, address indexed owner, address indexed seller, address agent, uint256 amount, bytes32 terms
    );
    event Funds(address indexed account, uint256 amount, bool deposit);
    event PolicyChanged(address indexed owner, address indexed agent, uint256 version);
    event Permission(address indexed owner, address indexed agent, address indexed seller, bool enabled);
    bool private entered;
    uint256 public activeJobs;
    modifier lock() {
        require(!entered);
        entered = true;
        _;
        entered = false;
    }

    function initialize(address t, address fee, address judge, address admin) external initializer onlyProxy {
        if (block.chainid == 8453) {
            require(
                t == 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 && fee == 0x373DFbdE11EB02B1605bC7eB1E25a6bb7Abd38b2
                    && judge == 0xF7A27e282EF3817905A59411663d8931A187f604
            );
        } else {
            require(block.chainid == 31337 || block.chainid == 84532);
        }
        require(
            t.code.length > 0 && Cash(t).decimals() == 6 && fee != judge && fee != address(0) && judge != address(0)
                && fee != t && judge != t && fee != address(this) && judge != address(this)
        );
        token = Cash(t);
        treasury = fee;
        arbiter = judge;
        __Ownable_init(admin);
        __Ownable2Step_init();
        __UUPSUpgradeable_init();
        _settings(Settings(100000, 100e6, 300, 3 days, 14 days));
    }

    function deposit(uint256 n) external lock {
        require(open && invited[msg.sender], "closed");
        uint256 beforeBal = token.balanceOf(address(this));
        require(
            n > 0 && token.transferFrom(msg.sender, address(this), n) && token.balanceOf(address(this)) == beforeBal + n
        );
        balance[msg.sender] += n;
        emit Funds(msg.sender, n, true);
    }

    function withdraw(uint256 n) external lock {
        require(n > 0);
        balance[msg.sender] -= n;
        require(token.transfer(msg.sender, n));
        emit Funds(msg.sender, n, false);
    }

    function configure(address a, uint256 cap, uint256 day, uint256 month, uint256 until) external lock {
        require(
            a != address(0) && a != msg.sender && a != arbiter && a != treasury && a != address(this)
                && a != address(token)
        );
        require(
            cap >= settings.minimum && cap <= settings.maximum && cap <= day && day <= month && until > block.timestamp
                && until <= block.timestamp + 365 days
        );
        uint256 v = policy[msg.sender][a].version + 1;
        policy[msg.sender][a] = Policy(cap, day, month, until, v);
        emit PolicyChanged(msg.sender, a, v);
    }

    function revoke(address a) external lock {
        Policy storage p = policy[msg.sender][a];
        p.until = 0;
        emit PolicyChanged(msg.sender, a, ++p.version);
    }

    function allowSeller(address a, address s, bool ok) external lock {
        Policy storage p = policy[msg.sender][a];
        require(
            p.until > block.timestamp && s != a && s != msg.sender && s != treasury && s != arbiter && s != address(0)
                && s != address(this) && s != address(token)
        );
        allowed[msg.sender][a][s] = ok ? p.version : 0;
        emit Permission(msg.sender, a, s, ok);
    }

    function charge(address o, uint256 period, uint256 n, uint256 limit) private {
        bytes32 k = keccak256(abi.encode(o, msg.sender, period, block.timestamp / period));
        spent[k] += n;
        require(spent[k] <= limit, "budget");
    }

    function hire(
        address o,
        bytes32 ref,
        address s,
        uint256 n,
        bytes32 terms,
        uint256 due,
        uint256 expectedRevision,
        uint256 expectedPolicy
    ) external lock returns (bytes32 id) {
        require(open && invited[o] && invited[msg.sender] && invited[s], "closed");
        Policy memory p = policy[o][msg.sender];
        require(
            expectedRevision == revision && expectedPolicy == p.version && o != arbiter && o != treasury
                && p.until > block.timestamp && allowed[o][msg.sender][s] == p.version,
            "permission"
        );
        require(
            ref != 0 && terms != 0 && n >= settings.minimum && n <= settings.maximum && n <= p.perJob
                && due >= block.timestamp + 1 days && due <= block.timestamp + 30 days
        );
        id = keccak256(abi.encode(block.chainid, address(this), o, msg.sender, ref));
        require(jobs[id].state == State.None);
        charge(o, 1 days, n, p.daily);
        charge(o, 30 days, n, p.monthly);
        balance[o] -= n;
        jobs[id] = Job(o, msg.sender, s, n, due, p.version, terms, 0, State.Funded);
        activeJobs++;
        agreed[id] = settings;
        emit TermsLocked(id, revision);
        emit Hired(id, o, s, msg.sender, n, terms);
        emit Changed(id, State.Funded, due);
    }

    function deliver(bytes32 id, bytes32 proof) external lock {
        Job storage j = jobs[id];
        require(j.state == State.Funded && msg.sender == j.seller && proof != 0 && block.timestamp <= j.deadline);
        j.proof = proof;
        j.deadline = block.timestamp + agreed[id].review;
        j.state = State.Delivered;
        emit Changed(id, j.state, j.deadline);
    }

    function buyer(Job storage j) private view returns (bool) {
        Policy storage p = policy[j.owner][j.agent];
        return msg.sender == j.owner
            || (msg.sender == j.agent
                && open
                && invited[j.agent]
                && invited[j.seller]
                && invited[j.owner]
                && p.until > block.timestamp
                && p.version == j.version
                && allowed[j.owner][j.agent][j.seller] == j.version);
    }

    function approve(bytes32 id) external lock {
        Job storage j = jobs[id];
        require(j.state == State.Delivered && buyer(j) && block.timestamp <= j.deadline);
        finish(id, true);
    }

    function dispute(bytes32 id) external lock {
        Job storage j = jobs[id];
        require(j.state == State.Delivered && (buyer(j) || msg.sender == j.seller) && block.timestamp <= j.deadline);
        escalate(id);
    }

    function escalate(bytes32 id) private {
        Job storage j = jobs[id];
        j.state = State.Disputed;
        j.deadline = block.timestamp + agreed[id].arbitration;
        emit Changed(id, j.state, j.deadline);
    }

    function resolve(bytes32 id, bool pay) external lock {
        Job storage j = jobs[id];
        require(msg.sender == arbiter && j.state == State.Disputed && block.timestamp <= j.deadline);
        finish(id, pay);
    }

    function expire(bytes32 id) external lock {
        Job storage j = jobs[id];
        require(block.timestamp > j.deadline);
        if (j.state == State.Delivered) {
            escalate(id);
            return;
        }
        require(j.state == State.Funded || j.state == State.Disputed);
        finish(id, false);
    }

    function finish(bytes32 id, bool pay) private {
        Job storage j = jobs[id];
        activeJobs--;
        j.state = pay ? State.Paid : State.Refunded;
        if (pay) {
            uint256 fee = j.amount * agreed[id].feeBps / 10000;
            balance[treasury] += fee;
            balance[j.seller] += j.amount - fee;
        } else {
            balance[j.owner] += j.amount;
        }
        j.deadline = 0;
        emit Changed(id, j.state, 0);
    }
}
