<div align="center">

# ChainVault

**ERC-20 governance token, reward-streaming staking vault and token vesting - written in Solidity 0.8 on OpenZeppelin v5.**

[![CI](https://github.com/dangaura-tech/chainvault/actions/workflows/ci.yml/badge.svg)](https://github.com/dangaura-tech/chainvault/actions/workflows/ci.yml)
![Solidity](https://img.shields.io/badge/Solidity-0.8.24-363636?logo=solidity)
![Hardhat](https://img.shields.io/badge/Hardhat-2.x-f0d50c)
![License](https://img.shields.io/badge/license-MIT-green)

</div>

ChainVault is the on-chain core of a small DeFi protocol. It contains three contracts:

| Contract | Description |
|---|---|
| [`VaultToken`](contracts/token/VaultToken.sol) | Capped ERC-20 (`VLT`) with role-based minting, burning, EIP-2612 `permit` and ERC20Votes delegation for on-chain governance |
| [`StakingVault`](contracts/staking/StakingVault.sol) | Stake any ERC-20 and earn rewards streamed linearly over a period, distributed pro-rata in O(1) gas; early-withdrawal fee, pause switch, fee-on-transfer support |
| [`TokenVesting`](contracts/vesting/TokenVesting.sol) | Cliff + linear vesting for many beneficiaries, with optional revocation that pays out the vested part and refunds the rest |
| [`VaultGovernor`](contracts/governance/VaultGovernor.sol) | OpenZeppelin Governor: VLT-weighted proposals and voting, quorum as a fraction of supply, execution through the timelock |
| [`VaultTimelock`](contracts/governance/VaultTimelock.sol) | TimelockController that owns the vault and vesting contracts; enforces a delay before any passed proposal runs |

## How the reward accounting works

The vault keeps a global accumulator `rewardPerTokenStored` - the reward earned by one
staked token since the start. Every user action first brings it up to date:

```
rewardPerToken = rewardPerTokenStored + (min(now, periodFinish) - lastUpdateTime) * rewardRate * 1e18 / totalSupply
earned(user)   = balance(user) * (rewardPerToken - userRewardPerTokenPaid[user]) / 1e18 + rewards[user]
```

Because each user only stores a snapshot of the accumulator, staking, withdrawing and
claiming all cost **O(1) gas**, regardless of the number of stakers. When a new reward
amount is notified while a period is running, the leftover rewards are rolled into the
new period. The vault also refuses to promise more rewards than it holds.

## Governance

After deployment, the vault and vesting contracts are owned by `VaultTimelock`. Changing a
protocol parameter therefore requires a governance proposal:

```
holder delegates VLT ─► propose(targets, values, calldatas, description)     [≥ proposal threshold]
   └─ voting delay ─► castVote (for / against / abstain), weighted by votes at the snapshot
   └─ voting period ends: Succeeded if for > against and quorum (for + abstain) is reached
   └─ queue ─► VaultTimelock (min delay: users can exit before the change applies)
   └─ execute ─► e.g. StakingVault.setLockParams(...)
```

* Only the governor holds `PROPOSER_ROLE` / `CANCELLER_ROLE`; execution is open to anyone
  once the delay has passed. The deployer renounces the timelock admin role.
* Voting power comes from ERC20Votes checkpoints at the proposal snapshot, so tokens moved
  after the snapshot cannot be used to swing a vote.
* Defaults in `scripts/deploy.ts`: voting delay ~1 day, voting period ~1 week, threshold
  100,000 VLT, quorum 4 % of supply, timelock delay 2 days.

`test/Governance.test.ts` walks through the full lifecycle (propose → vote → queue →
execute) and covers quorum failure, majority against, proposal threshold, double voting and
snapshot semantics.

## Merkle airdrops

`MerkleDistributor` distributes tokens to thousands of accounts while storing only a single
32-byte Merkle root on-chain. Each recipient (or anyone relaying for them) submits a proof of
their `(index, account, amount)` leaf, and claims are tracked in a bitmap (one storage slot per
256 recipients). Leaves are double-hashed, which rules out second-preimage attacks with
internal nodes, and match OpenZeppelin's `StandardMerkleTree` encoding. `claimTo` lets a
recipient send their allocation to another wallet. After `claimDeadline` the owner, typically
the governance timelock, sweeps whatever is unclaimed.

```bash
# allocations.csv: address,amount (whole tokens)
npx ts-node scripts/build-merkle.ts allocations.csv distribution.json   # root + per-address proofs
```

Deploy with the printed root, fund the contract with the total, and serve `distribution.json`
to a claim page, which looks up the connecting address and calls `claim(index, account, amount, proof)`.

## Security considerations

- `ReentrancyGuard` on every state-changing user function, checks-effects-interactions ordering
- `SafeERC20` for all token transfers; staking credits the **received** amount (fee-on-transfer tokens)
- `Pausable` blocks new stakes only - users can **always** withdraw and claim
- The early-withdrawal fee is capped at 10 % (`MAX_FEE_BPS`)
- The owner cannot recover the staking token; note that the owner *can* recover reward
  tokens, so in production the owner should be a timelock / multisig
- Custom errors instead of revert strings (cheaper and easier to test)

> This code has not been audited. Do not use it with real funds without an independent audit.

## Getting started

```bash
git clone https://github.com/dangaura-tech/chainvault.git
cd chainvault
npm install
npm run compile
npm test             # unit + governance tests
npm run coverage     # solidity-coverage report
npm run gas          # gas usage per function
npm run lint         # solhint
```

### Local deployment

```bash
npx hardhat node          # terminal 1: local chain with funded accounts
npm run deploy:local      # terminal 2: deploy token, vault, vesting and governance; start a reward period
```

### Testnet deployment (Sepolia)

```bash
cp .env.example .env      # fill PRIVATE_KEY, SEPOLIA_RPC_URL, ETHERSCAN_API_KEY
npm run deploy:sepolia
npx hardhat verify --network sepolia <address> <constructor args...>
```

## Usage example (ethers v6)

```ts
const vault = await ethers.getContractAt("StakingVault", VAULT_ADDRESS);
await token.approve(vault, ethers.parseEther("100"));
await vault.stake(ethers.parseEther("100"));

console.log("pending:", ethers.formatEther(await vault.earned(me)));
await vault.getReward();   // claim rewards
await vault.exit();        // withdraw everything + claim
```

Staking without a separate approval transaction (EIP-2612, requires a permit-enabled staking token),
or on behalf of another account:

```ts
const sig = ethers.Signature.from(await me.signTypedData(domain, types, { owner, spender: vault, value, nonce, deadline }));
await vault.stakeWithPermit(value, deadline, sig.v, sig.r, sig.s);   // permit + stake in one transaction
await vault.stakeFor(beneficiary, value);                            // tokens from caller, stake credited to beneficiary
```

`stakeWithPermit` skips the permit when the allowance already suffices, so a front-run of the signature
cannot make it revert.

## Project structure

```
contracts/
├── token/VaultToken.sol
├── staking/StakingVault.sol
├── vesting/TokenVesting.sol
├── governance/VaultGovernor.sol
├── governance/VaultTimelock.sol
├── distribution/MerkleDistributor.sol
└── mocks/                     # MockERC20 (optional transfer fee), MockPermitToken (EIP-2612)
scripts/deploy.ts
scripts/build-merkle.ts        # CSV -> Merkle root and proofs (scripts/lib/merkle.ts)
test/                          # Hardhat + chai + network-helpers (time travel)
docs/design.md
```

## License

MIT © Dang Truong Minh Le
