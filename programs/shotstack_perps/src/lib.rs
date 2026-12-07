use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

declare_id!("31qdjiZnybULTWxgkNHiR5MT3KSQ695FUdtMAfpWGiuD");

const BPS: u64 = 10_000;
const MIN_LEVERAGE_BPS: u64 = 10_000; // 1x
const MAX_LEVERAGE_BPS: u64 = 100_000; // 10x

/// A single mUSDC-collateral perp venue. ShotStack's vault PDA opens real
/// leveraged positions here with the same CPI boundary it would use for any
/// third-party perp DEX.
#[account]
#[derive(InitSpace)]
pub struct Market {
    pub authority: Pubkey,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub open_positions: u64,
    pub bump: u8,
}

/// A leveraged position owned by the trader PDA that opened it.
#[account]
#[derive(InitSpace)]
pub struct Position {
    pub market: Pubkey,
    pub trader: Pubkey,
    pub authority: Pubkey,
    pub res_id: u64,
    pub collateral: u64,
    pub leverage_bps: u64,
    /// 1 = long, 0 = short.
    pub side: u8,
    pub entry_price: u64,
    /// 0 = open, 1 = closed.
    pub status: u8,
    pub bump: u8,
}

#[error_code]
pub enum PerpsError {
    #[msg("collateral must be greater than zero")]
    ZeroCollateral,
    #[msg("leverage must be between 1x and 10x")]
    BadLeverage,
    #[msg("side must be 0 (short) or 1 (long)")]
    BadSide,
    #[msg("price must be greater than zero")]
    BadPrice,
    #[msg("collateral mint does not match the market")]
    WrongMint,
    #[msg("position is already closed")]
    AlreadyClosed,
    #[msg("position belongs to a different trader")]
    WrongTrader,
}

#[event]
pub struct PositionOpened {
    pub position: Pubkey,
    pub trader: Pubkey,
    pub res_id: u64,
    pub collateral: u64,
    pub leverage_bps: u64,
    pub side: u8,
    pub entry_price: u64,
}

#[event]
pub struct PositionClosed {
    pub position: Pubkey,
    pub exit_price: u64,
    pub payout: u64,
}

#[program]
pub mod shotstack_perps {
    use super::*;

    /// Create the singleton mUSDC market and its token vault.
    pub fn initialize_market(ctx: Context<InitializeMarket>) -> Result<()> {
        let market = &mut ctx.accounts.market;
        market.authority = ctx.accounts.authority.key();
        market.mint = ctx.accounts.mint.key();
        market.vault = ctx.accounts.market_vault.key();
        market.open_positions = 0;
        market.bump = ctx.bumps.market;
        Ok(())
    }

    /// Open a leveraged position funded by the trader's own token account.
    /// `trader` signs — ShotStack's vault PDA signs through `invoke_signed`,
    /// so the position is owned by the vault, never by a hot wallet.
    pub fn open_position(
        ctx: Context<OpenPosition>,
        res_id: u64,
        collateral: u64,
        leverage_bps: u64,
        side: u8,
        entry_price: u64,
    ) -> Result<()> {
        require!(collateral > 0, PerpsError::ZeroCollateral);
        require!(
            (MIN_LEVERAGE_BPS..=MAX_LEVERAGE_BPS).contains(&leverage_bps),
            PerpsError::BadLeverage
        );
        require!(side <= 1, PerpsError::BadSide);
        require!(entry_price > 0, PerpsError::BadPrice);
        require_keys_eq!(
            ctx.accounts.market.mint,
            ctx.accounts.trader_token.mint,
            PerpsError::WrongMint
        );

        let cpi = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.trader_token.to_account_info(),
                to: ctx.accounts.market_vault.to_account_info(),
                authority: ctx.accounts.trader.to_account_info(),
            },
        );
        token::transfer(cpi, collateral)?;

        let position = &mut ctx.accounts.position;
        position.market = ctx.accounts.market.key();
        position.trader = ctx.accounts.trader.key();
        position.authority = ctx.accounts.authority.key();
        position.res_id = res_id;
        position.collateral = collateral;
        position.leverage_bps = leverage_bps;
        position.side = side;
        position.entry_price = entry_price;
        position.status = 0;
        position.bump = ctx.bumps.position;

        ctx.accounts.market.open_positions = ctx.accounts.market.open_positions.saturating_add(1);

        emit!(PositionOpened {
            position: position.key(),
            trader: position.trader,
            res_id,
            collateral,
            leverage_bps,
            side,
            entry_price,
        });
        Ok(())
    }

    /// Close a position at `exit_price`; payout is capped by the market vault.
    pub fn close_position(ctx: Context<ClosePosition>, exit_price: u64) -> Result<()> {
        let position = &mut ctx.accounts.position;
        require!(position.status == 0, PerpsError::AlreadyClosed);
        require!(exit_price > 0, PerpsError::BadPrice);
        require_keys_eq!(
            position.trader,
            ctx.accounts.trader.key(),
            PerpsError::WrongTrader
        );

        let size = (position.collateral as u128) * (position.leverage_bps as u128) / (BPS as u128);
        let diff = if exit_price >= position.entry_price {
            (exit_price - position.entry_price) as u128
        } else {
            (position.entry_price - exit_price) as u128
        };
        let move_pnl = size.saturating_mul(diff) / (position.entry_price as u128);
        let in_profit = (position.side == 1 && exit_price >= position.entry_price)
            || (position.side == 0 && exit_price < position.entry_price);
        let payout_u128 = if in_profit {
            (position.collateral as u128).saturating_add(move_pnl)
        } else {
            (position.collateral as u128).saturating_sub(move_pnl)
        };
        let vault_balance = ctx.accounts.market_vault.amount as u128;
        let payout = payout_u128.min(vault_balance).min(u64::MAX as u128) as u64;

        let market = &ctx.accounts.market;
        let seeds = &[b"market".as_ref(), market.mint.as_ref(), &[market.bump]];
        let signer = &[&seeds[..]];
        let cpi = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.market_vault.to_account_info(),
                to: ctx.accounts.trader_token.to_account_info(),
                authority: market.to_account_info(),
            },
            signer,
        );
        token::transfer(cpi, payout)?;

        position.status = 1;
        ctx.accounts.market.open_positions = ctx.accounts.market.open_positions.saturating_sub(1);

        emit!(PositionClosed {
            position: position.key(),
            exit_price,
            payout,
        });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializeMarket<'info> {
    pub mint: Account<'info, Mint>,

    #[account(
        init,
        payer = authority,
        space = 8 + Market::INIT_SPACE,
        seeds = [b"market", mint.key().as_ref()],
        bump
    )]
    pub market: Account<'info, Market>,

    #[account(
        init,
        payer = authority,
        token::mint = mint,
        token::authority = market,
        seeds = [b"market_vault", mint.key().as_ref()],
        bump
    )]
    pub market_vault: Account<'info, TokenAccount>,

    #[account(mut)]
    pub authority: Signer<'info>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
#[instruction(res_id: u64)]
pub struct OpenPosition<'info> {
    #[account(mut, seeds = [b"market", market.mint.as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,

    #[account(mut, address = market.vault)]
    pub market_vault: Account<'info, TokenAccount>,

    /// The ShotStack vault PDA; signs via `invoke_signed` from the vault program.
    pub trader: Signer<'info>,

    #[account(mut, token::mint = market.mint, token::authority = trader)]
    pub trader_token: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = payer,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"position", trader.key().as_ref(), res_id.to_le_bytes().as_ref()],
        bump
    )]
    pub position: Account<'info, Position>,

    #[account(mut)]
    pub payer: Signer<'info>,

    /// CHECK: human owner recorded for display only; not a signer.
    pub authority: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    #[account(mut, seeds = [b"market", market.mint.as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,

    #[account(mut, address = market.vault)]
    pub market_vault: Account<'info, TokenAccount>,

    pub trader: Signer<'info>,

    #[account(
        mut,
        seeds = [b"position", trader.key().as_ref(), position.res_id.to_le_bytes().as_ref()],
        bump = position.bump
    )]
    pub position: Account<'info, Position>,

    #[account(mut, token::mint = market.mint, token::authority = trader)]
    pub trader_token: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}
