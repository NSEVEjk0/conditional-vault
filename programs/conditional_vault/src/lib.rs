use anchor_lang::prelude::*;
use anchor_lang::Discriminator;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    system_instruction,
    system_program,
};
use anchor_spl::token::{self, Token, TokenAccount, Transfer};

declare_id!("CKarDbXtbs71oJT9PqzwjwPCbGLjfxGdtwKwjw8fQmqr");

/// ShotStack Perps — the mUSDC reference perp venue our vault CPIs into.
pub const PERPS_PROGRAM_ID: Pubkey = Pubkey::new_from_array([
    29, 238, 93, 33, 248, 248, 31, 34, 108, 117, 211, 79, 105, 163, 143, 116, 39, 248, 211, 96, 93,
    71, 170, 62, 44, 137, 34, 134, 91, 106, 248, 32,
]);
/// Instruction discriminators (sha256("global:<name>")[0..8]).
const PERPS_OPEN_POSITION_DISCRIMINATOR: [u8; 8] = [135, 128, 47, 77, 15, 152, 240, 49];
const PERPS_CLOSE_POSITION_DISCRIMINATOR: [u8; 8] = [123, 134, 81, 0, 49, 68, 98, 98];
/// Fixed 5x leverage for conditional perp shots.
const PERPS_LEVERAGE_BPS: u64 = 50_000;

/// PREDICT pm-AMM on Solana devnet/mainnet.
pub const PM_AMM_PROGRAM_ID: Pubkey = Pubkey::new_from_array([
    230, 11, 216, 166, 97, 199, 123, 207, 167, 171, 211, 156, 233, 61, 237, 53, 57, 36, 9, 216,
    222, 103, 112, 255, 94, 34, 20, 176, 230, 154, 132, 194,
]);
const PM_AMM_SWAP_DISCRIMINATOR: [u8; 8] = [248, 198, 158, 145, 225, 117, 135, 200];

/// One vault per authority. A single deposit backs many conditional reservations;
/// `epoch` is bumped by the first `settle` to win, which invalidates every other
/// open reservation in the same slot (strict mutual exclusion, no overspend).
#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub authority: Pubkey,
    pub usdc_mint: Pubkey,
    pub vault_token: Pubkey,
    pub epoch: u64,
    pub bump: u8,
}

/// A single conditional reservation (one "shot"). `epoch` is the vault epoch at
/// reservation time; a reservation is live only while `epoch == vault.epoch`.
#[account]
#[derive(InitSpace)]
pub struct Reservation {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub res_id: u64,
    pub epoch: u64,
    pub amount: u64,
    /// 0 = pm-AMM prediction, 1 = perp limit release.
    pub venue: u8,
    /// 0 = NO, 1 = YES (pm-AMM only).
    pub side: u8,
    /// Price/probability threshold. Predictions use bps (0..=10_000).
    pub trigger_price: u64,
    /// pm-AMM market PDA for prediction shots; default for perp shots.
    pub target_market: Pubkey,
    /// 0 = open, 1 = settled.
    pub status: u8,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ReservationParams {
    pub res_id: u64,
    pub amount: u64,
    pub venue: u8,
    pub side: u8,
    pub trigger_price: u64,
    pub target_market: Pubkey,
}

#[program]
pub mod conditional_vault {
    use super::*;

    /// Create the singleton vault for `authority`.
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        v.authority = ctx.accounts.authority.key();
        v.usdc_mint = ctx.accounts.usdc_mint.key();
        v.vault_token = ctx.accounts.vault_token.key();
        v.epoch = 0;
        v.bump = ctx.bumps.vault;
        Ok(())
    }

    /// Fund the vault with `amount` of mUSDC (owner = user).
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, ErrorCode::ZeroAmount);
        let cpi = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.user_token.to_account_info(),
                to: ctx.accounts.vault_token.to_account_info(),
                authority: ctx.accounts.authority.to_account_info(),
            },
        );
        token::transfer(cpi, amount)
    }

    /// Reserve `amount` for one conditional shot. `res_id` is a per-vault counter.
    /// Live only while the vault epoch is unchanged.
    pub fn reserve(
        ctx: Context<Reserve>,
        res_id: u64,
        amount: u64,
        venue: u8,
        side: u8,
        trigger_price: u64,
        target_market: Pubkey,
    ) -> Result<()> {
        require!(amount > 0, ErrorCode::ZeroAmount);
        require!(venue <= 1, ErrorCode::BadVenue);
        require!(side <= 1, ErrorCode::BadSide);
        if venue == 0 {
            require!(target_market != Pubkey::default(), ErrorCode::BadMarket);
        }

        let v = &ctx.accounts.vault;
        require!(ctx.accounts.owner.key() == v.authority, ErrorCode::NotAuthority);
        let r = &mut ctx.accounts.reservation;
        r.vault = v.key();
        r.owner = ctx.accounts.owner.key();
        r.res_id = res_id;
        r.epoch = v.epoch;
        r.amount = amount;
        r.venue = venue;
        r.side = side;
        r.trigger_price = trigger_price;
        r.target_market = target_market;
        r.status = 0;
        r.bump = ctx.bumps.reservation;
        Ok(())
    }

    /// Arm up to 10 reservations in one signed transaction. The frontend uses
    /// this for the "one signature, ten shots" flow.
    pub fn batch_reserve<'info>(
        ctx: Context<'_, '_, '_, 'info, BatchReserve<'info>>,
        shots: Vec<ReservationParams>,
    ) -> Result<()> {
        require!(!shots.is_empty() && shots.len() <= 10, ErrorCode::BadBatch);
        let v = &ctx.accounts.vault;
        let vault_key = v.key();
        require!(ctx.accounts.owner.key() == v.authority, ErrorCode::NotAuthority);

        let rent = Rent::get()?;
        let space = 8 + Reservation::INIT_SPACE;
        let lamports = rent.minimum_balance(space);
        let owner = ctx.accounts.owner.to_account_info();
        let system_program = ctx.accounts.system_program.to_account_info();

        for (index, shot) in shots.iter().enumerate() {
            require!(shot.amount > 0, ErrorCode::ZeroAmount);
            require!(shot.venue <= 1, ErrorCode::BadVenue);
            require!(shot.side <= 1, ErrorCode::BadSide);
            if shot.venue == 0 {
                require!(shot.target_market != Pubkey::default(), ErrorCode::BadMarket);
            }

            let account = ctx
                .remaining_accounts
                .get(index)
                .ok_or(ErrorCode::BadBatch)?
                .to_account_info();
            let res_id_bytes = shot.res_id.to_le_bytes();
            let (expected, bump) = Pubkey::find_program_address(
                &[b"res", vault_key.as_ref(), res_id_bytes.as_ref()],
                ctx.program_id,
            );
            require_keys_eq!(account.key(), expected, ErrorCode::WrongReservation);
            require!(account.data_is_empty(), ErrorCode::ReservationExists);

            let create_ix = system_instruction::create_account(
                &owner.key(),
                &account.key(),
                lamports,
                space as u64,
                ctx.program_id,
            );
            let seeds = [b"res".as_ref(), vault_key.as_ref(), res_id_bytes.as_ref(), &[bump]];
            invoke_signed(
                &create_ix,
                &[owner.clone(), account.clone(), system_program.clone()],
                &[&seeds],
            )?;

            let reservation = Reservation {
                vault: vault_key,
                owner: owner.key(),
                res_id: shot.res_id,
                epoch: v.epoch,
                amount: shot.amount,
                venue: shot.venue,
                side: shot.side,
                trigger_price: shot.trigger_price,
                target_market: shot.target_market,
                status: 0,
                bump,
            };
            let mut data = account.try_borrow_mut_data()?;
            data[..8].copy_from_slice(&Reservation::DISCRIMINATOR);
            reservation.serialize(&mut &mut data[8..])?;
        }
        Ok(())
    }

    /// Permissionless settlement for a perp-limit shot. The vault PDA CPI-opens
    /// a real leveraged position on ShotStack Perps with the reserved mUSDC as
    /// margin. The first settle bumps `vault.epoch`, atomically invalidating
    /// every other open shot.
    pub fn settle(ctx: Context<Settle>, price: u64) -> Result<()> {
        let (authority, bump, res_id, amount, side) = {
            let v = &ctx.accounts.vault;
            let r = &ctx.accounts.reservation;
            require!(r.status == 0, ErrorCode::AlreadySettled);
            require!(r.epoch == v.epoch, ErrorCode::InvalidEpoch);
            require!(r.venue == 1, ErrorCode::WrongVenue);
            require!(price >= r.trigger_price, ErrorCode::TriggerNotMet);
            (v.authority, v.bump, r.res_id, r.amount, r.side)
        };

        require_keys_eq!(
            *ctx.accounts.perps_market.to_account_info().owner,
            PERPS_PROGRAM_ID,
            ErrorCode::WrongPerpsMarket
        );

        let mut data = Vec::with_capacity(33);
        data.extend_from_slice(&PERPS_OPEN_POSITION_DISCRIMINATOR);
        data.extend_from_slice(&res_id.to_le_bytes());
        data.extend_from_slice(&amount.to_le_bytes());
        data.extend_from_slice(&PERPS_LEVERAGE_BPS.to_le_bytes());
        data.push(side);
        data.extend_from_slice(&price.to_le_bytes());

        let ix = Instruction {
            program_id: PERPS_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.perps_market.key(), false),
                AccountMeta::new(ctx.accounts.perps_market_vault.key(), false),
                AccountMeta::new_readonly(ctx.accounts.vault.key(), true),
                AccountMeta::new(ctx.accounts.vault_token.key(), false),
                AccountMeta::new(ctx.accounts.perps_position.key(), false),
                AccountMeta::new(ctx.accounts.payer.key(), true),
                AccountMeta::new_readonly(ctx.accounts.owner_authority.key(), false),
                AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
                AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
            ],
            data,
        };

        let vault_seeds = &[b"vault".as_ref(), authority.as_ref(), &[bump]];
        let signer = &[&vault_seeds[..]];
        invoke_signed(
            &ix,
            &[
                ctx.accounts.perps_market.to_account_info(),
                ctx.accounts.perps_market_vault.to_account_info(),
                ctx.accounts.vault.to_account_info(),
                ctx.accounts.vault_token.to_account_info(),
                ctx.accounts.perps_position.to_account_info(),
                ctx.accounts.payer.to_account_info(),
                ctx.accounts.owner_authority.to_account_info(),
                ctx.accounts.token_program.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
                ctx.accounts.perps_program.to_account_info(),
            ],
            signer,
        )?;

        let v = &mut ctx.accounts.vault;
        v.epoch += 1;
        ctx.accounts.reservation.status = 1;
        emit!(ShotSettled {
            res_id,
            amount,
            venue: 1,
            side,
            epoch: v.epoch,
        });
        Ok(())
    }

    /// Close a perp position opened by `settle` and forward the payout to the
    /// reservation owner. Permissionless: anyone can close on the owner's behalf.
    pub fn close_perp(ctx: Context<ClosePerp>, exit_price: u64) -> Result<()> {
        let (authority, bump, res_id) = {
            let v = &ctx.accounts.vault;
            let r = &ctx.accounts.reservation;
            require!(r.status == 1, ErrorCode::NotSettled);
            require!(r.venue == 1, ErrorCode::WrongVenue);
            (v.authority, v.bump, r.res_id)
        };

        let mut data = Vec::with_capacity(16);
        data.extend_from_slice(&PERPS_CLOSE_POSITION_DISCRIMINATOR);
        data.extend_from_slice(&exit_price.to_le_bytes());

        let ix = Instruction {
            program_id: PERPS_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.perps_market.key(), false),
                AccountMeta::new(ctx.accounts.perps_market_vault.key(), false),
                AccountMeta::new_readonly(ctx.accounts.vault.key(), true),
                AccountMeta::new(ctx.accounts.perps_position.key(), false),
                AccountMeta::new(ctx.accounts.vault_token.key(), false),
                AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
            ],
            data,
        };

        let before = ctx.accounts.vault_token.amount;
        let vault_seeds = &[b"vault".as_ref(), authority.as_ref(), &[bump]];
        let signer = &[&vault_seeds[..]];
        invoke_signed(
            &ix,
            &[
                ctx.accounts.perps_market.to_account_info(),
                ctx.accounts.perps_market_vault.to_account_info(),
                ctx.accounts.vault.to_account_info(),
                ctx.accounts.perps_position.to_account_info(),
                ctx.accounts.vault_token.to_account_info(),
                ctx.accounts.token_program.to_account_info(),
                ctx.accounts.perps_program.to_account_info(),
            ],
            signer,
        )?;

        ctx.accounts.vault_token.reload()?;
        let payout = ctx.accounts.vault_token.amount.saturating_sub(before);
        if payout > 0 {
            let cpi = CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault_token.to_account_info(),
                    to: ctx.accounts.owner_token.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                signer,
            );
            token::transfer(cpi, payout)?;
        }

        emit!(PerpClosed { res_id, payout });
        Ok(())
    }

    /// Permissionless settlement for a pm-AMM prediction shot. The vault PDA
    /// signs a real `swap(usdcToYes|usdcToNo)` CPI, then forwards the received
    /// outcome tokens to the reservation owner. CPI failure reverts the epoch
    /// bump, so the vault cannot be double-spent.
    pub fn settle_predict(ctx: Context<SettlePredict>, price: u64, min_output: u64) -> Result<()> {
        let (authority, bump, res_id, amount, side) = {
            let v = &ctx.accounts.vault;
            let r = &ctx.accounts.reservation;
            require!(r.status == 0, ErrorCode::AlreadySettled);
            require!(r.epoch == v.epoch, ErrorCode::InvalidEpoch);
            require!(r.venue == 0, ErrorCode::WrongVenue);
            require!(price >= r.trigger_price, ErrorCode::TriggerNotMet);
            (v.authority, v.bump, r.res_id, r.amount, r.side)
        };
        require_keys_eq!(ctx.accounts.pm_amm_program.key(), PM_AMM_PROGRAM_ID, ErrorCode::WrongPmAmmProgram);
        require_keys_eq!(
            ctx.accounts.pm_amm_market.key(),
            ctx.accounts.reservation.target_market,
            ErrorCode::WrongMarket
        );
        require_keys_eq!(
            ctx.accounts.collateral_mint.key(),
            ctx.accounts.vault.usdc_mint,
            ErrorCode::WrongMint
        );

        let before_yes = ctx.accounts.vault_yes.amount;
        let before_no = ctx.accounts.vault_no.amount;

        let mut data = Vec::with_capacity(25);
        data.extend_from_slice(&PM_AMM_SWAP_DISCRIMINATOR);
        // pm-AMM SwapDirection: 0 = UsdcToYes, 1 = UsdcToNo.
        data.push(if side == 1 { 0 } else { 1 });
        data.extend_from_slice(&amount.to_le_bytes());
        data.extend_from_slice(&min_output.to_le_bytes());

        let ix = Instruction {
            program_id: PM_AMM_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.vault.key(), true),
                AccountMeta::new(ctx.accounts.pm_amm_market.key(), false),
                AccountMeta::new_readonly(ctx.accounts.collateral_mint.key(), false),
                AccountMeta::new(ctx.accounts.yes_mint.key(), false),
                AccountMeta::new(ctx.accounts.no_mint.key(), false),
                AccountMeta::new(ctx.accounts.pm_amm_vault.key(), false),
                AccountMeta::new(ctx.accounts.vault_token.key(), false),
                AccountMeta::new(ctx.accounts.vault_yes.key(), false),
                AccountMeta::new(ctx.accounts.vault_no.key(), false),
                AccountMeta::new(ctx.accounts.dao_usdc.key(), false),
                AccountMeta::new(ctx.accounts.creator_usdc.key(), false),
                AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
            ],
            data,
        };

        let vault_seeds = &[b"vault".as_ref(), authority.as_ref(), &[bump]];
        let signer = &[&vault_seeds[..]];
        invoke_signed(
            &ix,
            &[
                ctx.accounts.vault.to_account_info(),
                ctx.accounts.pm_amm_market.to_account_info(),
                ctx.accounts.collateral_mint.to_account_info(),
                ctx.accounts.yes_mint.to_account_info(),
                ctx.accounts.no_mint.to_account_info(),
                ctx.accounts.pm_amm_vault.to_account_info(),
                ctx.accounts.vault_token.to_account_info(),
                ctx.accounts.vault_yes.to_account_info(),
                ctx.accounts.vault_no.to_account_info(),
                ctx.accounts.dao_usdc.to_account_info(),
                ctx.accounts.creator_usdc.to_account_info(),
                ctx.accounts.token_program.to_account_info(),
                ctx.accounts.pm_amm_program.to_account_info(),
            ],
            signer,
        )?;

        ctx.accounts.vault_yes.reload()?;
        ctx.accounts.vault_no.reload()?;
        let out_yes = ctx.accounts.vault_yes.amount.saturating_sub(before_yes);
        let out_no = ctx.accounts.vault_no.amount.saturating_sub(before_no);

        if out_yes > 0 {
            let transfer_ix = CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault_yes.to_account_info(),
                    to: ctx.accounts.owner_yes.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                signer,
            );
            token::transfer(transfer_ix, out_yes)?;
        }
        if out_no > 0 {
            let transfer_ix = CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault_no.to_account_info(),
                    to: ctx.accounts.owner_no.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                signer,
            );
            token::transfer(transfer_ix, out_no)?;
        }

        let v = &mut ctx.accounts.vault;
        v.epoch += 1;
        ctx.accounts.reservation.status = 1;
        emit!(ShotSettled {
            res_id,
            amount,
            venue: 0,
            side,
            epoch: v.epoch,
        });
        Ok(())
    }

    /// Close stale reservations (epoch < vault.epoch) and return their lamports
    /// to the owner. Pass the stale reservation accounts as remaining accounts.
    pub fn reclaim_rent<'a, 'b, 'c, 'info>(ctx: Context<'a, 'b, 'c, 'info, Reclaim<'info>>) -> Result<()> {
        let v = &ctx.accounts.vault;
        let program_id = ctx.program_id;
        let owner_key = ctx.accounts.owner.key();
        let mut reclaimed = 0u64;

        for acc in ctx.remaining_accounts.iter() {
            if acc.owner != program_id || !acc.is_writable {
                continue;
            }
            let r = {
                let data = acc.try_borrow_data()?;
                Reservation::try_deserialize(&mut &data[..])?
            };
            if r.epoch >= v.epoch || r.owner != owner_key {
                continue;
            }

            let destination = ctx.accounts.owner.to_account_info();
            let lamports = acc.lamports();
            **destination.lamports.borrow_mut() = destination
                .lamports()
                .checked_add(lamports)
                .ok_or(ErrorCode::RentOverflow)?;
            **acc.lamports.borrow_mut() = 0;

            {
                let mut data = acc.try_borrow_mut_data()?;
                data.fill(0);
            }
            acc.realloc(0, false)?;
            acc.assign(&system_program::ID);
            reclaimed += 1;
        }

        emit!(RentReclaimed { count: reclaimed });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub usdc_mint: Account<'info, anchor_spl::token::Mint>,
    #[account(
        init,
        payer = authority,
        space = 8 + Vault::INIT_SPACE,
        seeds = [b"vault", authority.key().as_ref()],
        bump,
    )]
    pub vault: Account<'info, Vault>,
    #[account(
        init,
        payer = authority,
        token::mint = usdc_mint,
        token::authority = vault,
        seeds = [b"vault_token", authority.key().as_ref()],
        bump,
    )]
    pub vault_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(res_id: u64)]
pub struct Reserve<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"vault", owner.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(
        init,
        payer = owner,
        space = 8 + Reservation::INIT_SPACE,
        seeds = [b"res", vault.key().as_ref(), &res_id.to_le_bytes()],
        bump,
    )]
    pub reservation: Account<'info, Reservation>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct BatchReserve<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"vault", owner.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut, seeds = [b"vault", vault.authority.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(mut, seeds = [b"res", vault.key().as_ref(), &reservation.res_id.to_le_bytes()], bump = reservation.bump, has_one = vault)]
    pub reservation: Account<'info, Reservation>,
    #[account(mut, token::mint = vault.usdc_mint, token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    /// CHECK: ShotStack Perps program; address-constrained.
    #[account(address = PERPS_PROGRAM_ID)]
    pub perps_program: UncheckedAccount<'info>,
    /// CHECK: validated by the perps program (market PDA + its vault).
    #[account(mut)]
    pub perps_market: UncheckedAccount<'info>,
    /// CHECK: validated by the perps program (`address = market.vault`).
    #[account(mut)]
    pub perps_market_vault: UncheckedAccount<'info>,
    /// CHECK: position PDA created by the perps program.
    #[account(mut)]
    pub perps_position: UncheckedAccount<'info>,
    /// CHECK: the human vault owner recorded on the position.
    #[account(address = vault.authority)]
    pub owner_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClosePerp<'info> {
    #[account(seeds = [b"vault", vault.authority.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(seeds = [b"res", vault.key().as_ref(), &reservation.res_id.to_le_bytes()], bump = reservation.bump, has_one = vault)]
    pub reservation: Account<'info, Reservation>,
    /// CHECK: ShotStack Perps program; address-constrained.
    #[account(address = PERPS_PROGRAM_ID)]
    pub perps_program: UncheckedAccount<'info>,
    /// CHECK: validated by the perps program.
    #[account(mut)]
    pub perps_market: UncheckedAccount<'info>,
    /// CHECK: validated by the perps program.
    #[account(mut)]
    pub perps_market_vault: UncheckedAccount<'info>,
    /// CHECK: position PDA closed by the perps program.
    #[account(mut)]
    pub perps_position: UncheckedAccount<'info>,
    #[account(mut, token::mint = vault.usdc_mint, token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    #[account(mut, token::mint = vault.usdc_mint, token::authority = reservation.owner)]
    pub owner_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct SettlePredict<'info> {
    #[account(mut, seeds = [b"vault", vault.authority.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut, seeds = [b"res", vault.key().as_ref(), &reservation.res_id.to_le_bytes()], bump = reservation.bump, has_one = vault)]
    pub reservation: Box<Account<'info, Reservation>>,
    #[account(mut, token::mint = vault.usdc_mint, token::authority = vault)]
    pub vault_token: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = yes_mint, token::authority = vault)]
    pub vault_yes: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = no_mint, token::authority = vault)]
    pub vault_no: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = yes_mint, token::authority = reservation.owner)]
    pub owner_yes: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = no_mint, token::authority = reservation.owner)]
    pub owner_no: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = reservation.target_market)]
    pub pm_amm_market: AccountInfo<'info>,
    #[account(address = vault.usdc_mint)]
    pub collateral_mint: AccountInfo<'info>,
    #[account(mut)]
    pub yes_mint: AccountInfo<'info>,
    #[account(mut)]
    pub no_mint: AccountInfo<'info>,
    #[account(mut)]
    pub pm_amm_vault: AccountInfo<'info>,
    #[account(mut)]
    pub dao_usdc: AccountInfo<'info>,
    #[account(mut)]
    pub creator_usdc: AccountInfo<'info>,
    pub token_program: Program<'info, Token>,
    #[account(address = PM_AMM_PROGRAM_ID)]
    pub pm_amm_program: AccountInfo<'info>,
}

#[derive(Accounts)]
pub struct Reclaim<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"vault", owner.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(seeds = [b"vault", authority.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(mut, token::mint = vault.usdc_mint, token::authority = authority)]
    pub user_token: Account<'info, TokenAccount>,
    #[account(mut, token::mint = vault.usdc_mint, token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct ShotSettled {
    pub res_id: u64,
    pub amount: u64,
    pub venue: u8,
    pub side: u8,
    pub epoch: u64,
}

#[event]
pub struct RentReclaimed {
    pub count: u64,
}

#[event]
pub struct PerpClosed {
    pub res_id: u64,
    pub payout: u64,
}

#[error_code]
pub enum ErrorCode {
    #[msg("amount must be positive")]
    ZeroAmount,
    #[msg("venue must be 0 (pm-AMM) or 1 (perp)")]
    BadVenue,
    #[msg("side must be 0 (NO) or 1 (YES)")]
    BadSide,
    #[msg("target market is required for pm-AMM shots")]
    BadMarket,
    #[msg("only the vault authority may reserve")]
    NotAuthority,
    #[msg("reservation already settled")]
    AlreadySettled,
    #[msg("reservation epoch is stale (another shot already won)")]
    InvalidEpoch,
    #[msg("trigger price not met")]
    TriggerNotMet,
    #[msg("wrong venue for this settlement path")]
    WrongVenue,
    #[msg("wrong pm-AMM program")]
    WrongPmAmmProgram,
    #[msg("reservation market mismatch")]
    WrongMarket,
    #[msg("collateral mint mismatch")]
    WrongMint,
    #[msg("rent arithmetic overflow")]
    RentOverflow,
    #[msg("batch must contain 1..=10 reservations")]
    BadBatch,
    #[msg("reservation PDA does not match the requested shot")]
    WrongReservation,
    #[msg("reservation already exists")]
    ReservationExists,
    #[msg("perps market does not match the ShotStack Perps deployment")]
    WrongPerpsMarket,
    #[msg("reservation has not settled yet")]
    NotSettled,
}
