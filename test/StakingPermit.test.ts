import { loadFixture } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import { ethers } from "hardhat";

const e = (n: string | number) => ethers.parseEther(n.toString());

describe("StakingVault: permit and delegated staking", () => {
  async function deploy() {
    const [owner, alice, bob, treasury] = await ethers.getSigners();
    const stake = await ethers.deployContract("MockPermitToken", ["Stake", "STK"]);
    const reward = await ethers.deployContract("MockERC20", ["Reward", "RWD"]);
    const vault = await ethers.deployContract("StakingVault", [owner.address, stake, reward]);
    await vault.setLockParams(0, 0, treasury.address);
    await stake.mint(alice.address, e(1000));
    return { alice, bob, stake, vault };
  }

  async function sign(stake: any, owner: any, spender: any, value: bigint, deadline: number) {
    const { chainId } = await ethers.provider.getNetwork();
    const domain = { name: "Stake", version: "1", chainId, verifyingContract: await stake.getAddress() };
    const types = {
      Permit: [
        { name: "owner", type: "address" },
        { name: "spender", type: "address" },
        { name: "value", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    };
    const nonce = await stake.nonces(owner.address);
    const message = { owner: owner.address, spender: await spender.getAddress(), value, nonce, deadline };
    return ethers.Signature.from(await owner.signTypedData(domain, types, message));
  }

  const DEADLINE = 2 ** 31;

  it("stakes with a single permit signature and no prior approval", async () => {
    const { alice, stake, vault } = await loadFixture(deploy);
    const sig = await sign(stake, alice, vault, e(100), DEADLINE);
    await expect(vault.connect(alice).stakeWithPermit(e(100), DEADLINE, sig.v, sig.r, sig.s))
      .to.emit(vault, "Staked")
      .withArgs(alice.address, e(100));
    expect(await vault.balanceOf(alice.address)).to.equal(e(100));
  });

  it("survives a front-run permit but rejects an invalid signature", async () => {
    const { alice, bob, stake, vault } = await loadFixture(deploy);
    const sig = await sign(stake, alice, vault, e(50), DEADLINE);
    await stake.permit(alice.address, await vault.getAddress(), e(50), DEADLINE, sig.v, sig.r, sig.s); // front-run
    await vault.connect(alice).stakeWithPermit(e(50), DEADLINE, sig.v, sig.r, sig.s);
    expect(await vault.balanceOf(alice.address)).to.equal(e(50));

    const bad = await sign(stake, bob, vault, e(10), DEADLINE);
    await expect(
      vault.connect(alice).stakeWithPermit(e(10), DEADLINE, bad.v, bad.r, bad.s),
    ).to.be.revertedWithCustomError(vault, "PermitFailed");
  });

  it("stakes on behalf of another account", async () => {
    const { alice, bob, stake, vault } = await loadFixture(deploy);
    await stake.connect(alice).approve(vault, e(30));
    await expect(vault.connect(alice).stakeFor(bob.address, e(30)))
      .to.emit(vault, "Staked")
      .withArgs(bob.address, e(30));
    expect(await vault.balanceOf(bob.address)).to.equal(e(30));
    expect(await vault.balanceOf(alice.address)).to.equal(0);
    expect(await stake.balanceOf(alice.address)).to.equal(e(970));
    await expect(vault.connect(alice).stakeFor(ethers.ZeroAddress, e(1))).to.be.revertedWithCustomError(
      vault,
      "ZeroAddress",
    );
  });
});
