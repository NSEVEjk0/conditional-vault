import * as anchor from '@coral-xyz/anchor';
import { Program } from '@coral-xyz/anchor';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { getAccount, getAssociatedTokenAddressSync, createMint, mintTo } from '@solana/spl-token';
import { assert } from 'chai';
import { ConditionalVault } from '../target/types/conditional_vault';

describe('conditional_vault', () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.ConditionalVault as Program<ConditionalVault>;
  const authority = provider.wallet.publicKey;

  let usdcMint: PublicKey;
  let vaultPda: PublicKey;
  let vaultToken: PublicKey;

  const vaultSeeds = [Buffer.from('vault'), authority.toBuffer()];
  const u64Le = (n: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n);
    return b;
  };
  const resSeeds = (id: bigint) => [Buffer.from('res'), vaultPda.toBuffer(), u64Le(id)];

  before(async () => {
    usdcMint = await createMint(provider.connection, authority, authority, authority, 6);
    vaultPda = PublicKey.findProgramAddressSync(vaultSeeds, program.programId)[0];
    vaultToken = PublicKey.findProgramAddressSync([Buffer.from('vault_token'), authority.toBuffer()], program.programId)[0];
    await program.methods.initialize().accounts({ authority, usdcMint, vaultToken, tokenProgram: anchor.TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId }).rpc();
    const userToken = getAssociatedTokenAddressSync(usdcMint, authority);
    await mintTo(provider.connection, authority, usdcMint, userToken, authority, 1_000_000_000);
    await program.methods.deposit(new anchor.BN(500_000_000)).accounts({ authority, vault: vaultPda, userToken, vaultToken, tokenProgram: anchor.TOKEN_PROGRAM_ID }).rpc();
  });

  it('one deposit backs two reservations; a same-slot race yields exactly one winner', async () => {
    const mk = (id: bigint) => program.methods.reserve(id, new anchor.BN(500_000_000), 0, new anchor.BN(100))
      .accounts({ owner: authority, vault: vaultPda, systemProgram: SystemProgram.programId }).instruction();
    const tx1 = new anchor.web3.Transaction().add(await mk(1n));
    const tx2 = new anchor.web3.Transaction().add(await mk(2n));
    await provider.sendAndConfirm(tx1);
    await provider.sendAndConfirm(tx2);

    const r1 = PublicKey.findProgramAddressSync(resSeeds(1n), program.programId)[0];
    const r2 = PublicKey.findProgramAddressSync(resSeeds(2n), program.programId)[0];
    const dest = getAssociatedTokenAddressSync(usdcMint, authority);

    const settle = (res: PublicKey) => program.methods.settle(new anchor.BN(200))
      .accounts({ vault: vaultPda, reservation: res, vaultToken, destinationToken: dest, tokenProgram: anchor.TOKEN_PROGRAM_ID }).instruction();

    // Fire both in the same slot.
    const results = await Promise.allSettled([
      provider.sendAndConfirm(new anchor.web3.Transaction().add(await settle(r1))),
      provider.sendAndConfirm(new anchor.web3.Transaction().add(await settle(r2))),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    assert.equal(ok, 1, 'exactly one settle wins the same-slot race');

    const v = await program.account.vault.fetch(vaultPda);
    assert.equal(v.epoch.toNumber(), 1, 'epoch bumped once');
    const vaultBal = (await getAccount(provider.connection, vaultToken)).amount;
    assert.equal(vaultBal, 0n, 'vault fully released to the winner');
  });
});
