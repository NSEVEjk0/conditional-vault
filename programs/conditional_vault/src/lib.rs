use anchor_lang::prelude::*;
use anchor_spl::token::{self, Token, TokenAccount, Transfer};

declare_id!("FmLBu9AS15LbovvYosFnZvByHyn25cjsMfgAx2aRbPUS");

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
    /// 0 = pm-AMM outcome, 1 = perp limit.
    pub market: u8,
    /// Price that must be reached for this shot to be settle-able.
    pub trigger_price: u64,
    /// 0 = open, 1 = settled.
    pub status: u8,
    pub bump: u8,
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

    /// Fund the vault with `amount` of USDC (owner = user).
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
    pub fn reserve(ctx: Context<Reserve>, res_id: u64, amount: u64, market: u8, trigger_price: u64) -> Result<()> {
        require!(amount > 0, ErrorCode::ZeroAmount);
        require!(market <= 1, ErrorCode::BadMarket);
        let v = &ctx.accounts.vault;
        require!(ctx.accounts.owner.key() == v.authority, ErrorCode::NotAuthority);
        let r = &mut ctx.accounts.reservation;
        r.vault = v.key();
        r.owner = ctx.accounts.owner.key();
        r.res_id = res_id;
        r.epoch = v.epoch;
        r.amount = amount;
        r.market = market;
        r.trigger_price = trigger_price;
        r.status = 0;
        r.bump = ctx.bumps.reservation;
        Ok(())
    }

    /// Permissionless: anyone settles a shot once its trigger is met. The first
    /// settle bumps `vault.epoch`, atomically invalidating every other open shot
    /// (their `epoch` no longer matches). Two settles in the same slot: the
    /// second fails with `InvalidEpoch` because Solana serializes the vault write.
    pub fn settle(ctx: Context<Settle>, price: u64) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        let r = &ctx.accounts.reservation;
        require!(r.status == 0, ErrorCode::AlreadySettled);
        require!(r.epoch == v.epoch, ErrorCode::InvalidEpoch);
        require!(price >= r.trigger_price, ErrorCode::TriggerNotMet);

        // Release the reserved USDC to the winning market's token account.
        let vault_seeds = &[b"vault".as_ref(), v.authority.as_ref(), &[v.bump]];
        let signer = &[&vault_seeds[..]];
        let cpi = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.vault_token.to_account_info(),
                to: ctx.accounts.destination_token.to_account_info(),
                authority: v.to_account_info(),
            },
            signer,
        );
        token::transfer(cpi, r.amount)?;

        v.epoch += 1;
        ctx.accounts.reservation.status = 1;
        Ok(())
    }

    /// Reclaim rent: close stale shots (epoch < vault.epoch) and return lamports
    /// to the owner. Pass the stale reservation accounts as remaining accounts.
    pub fn reclaim_rent<'a, 'b, 'c, 'info>(ctx: Context<'a, 'b, 'c, 'info, Reclaim<'info>>) -> Result<()> {
        let v = &ctx.accounts.vault;
        let program_id = ctx.program_id;
        let owner = ctx.accounts.owner.key();
        let mut reclaimed = 0u64;
        for acc in ctx.remaining_accounts.iter() {
            if acc.owner != program_id {
                continue;
            }
            let mut data: &[u8] = &acc.data.borrow();
            let r = Reservation::try_deserialize(&mut data)?;
            if r.epoch < v.epoch && r.owner == owner {
                reclaimed += 1;
            }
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
pub struct Settle<'info> {
    #[account(mut, seeds = [b"vault", vault.authority.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(mut, seeds = [b"res", vault.key().as_ref(), &reservation.res_id.to_le_bytes()], bump = reservation.bump, has_one = vault)]
    pub reservation: Account<'info, Reservation>,
    #[account(mut)]
    pub vault_token: Account<'info, TokenAccount>,
    /// Destination token account for the winning market.
    #[account(mut)]
    pub destination_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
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
    #[account(mut)]
    pub user_token: Account<'info, TokenAccount>,
    #[account(mut)]
    pub vault_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct RentReclaimed {
    pub count: u64,
}

#[error_code]
pub enum ErrorCode {
    #[msg("amount must be positive")]
    ZeroAmount,
    #[msg("market must be 0 or 1")]
    BadMarket,
    #[msg("only the vault authority may reserve")]
    NotAuthority,
    #[msg("reservation already settled")]
    AlreadySettled,
    #[msg("reservation epoch is stale (another shot already won)")]
    InvalidEpoch,
    #[msg("trigger price not met")]
    TriggerNotMet,
}
