// Faithful off-chain model of programs/conditional_vault/src/lib.rs state machine.
// Mirrors the on-chain logic 1:1 (epoch mutual-exclusion, atomic release, rent
// reclaim) so the rules can be executed and adversarially tested without the
// Solana toolchain. `settle` is called sequentially to model Solana serializing
// two same-slot transactions that both write the vault account.

use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Err {
    ZeroAmount,
    BadMarket,
    BadSide,
    WrongVenue,
    NotAuthority,
    AlreadySettled,
    InvalidEpoch,
    TriggerNotMet,
    InsufficientFunds,
}

#[derive(Debug)]
pub struct Vault {
    pub authority: u64,
    pub epoch: u64,
    pub balance: u64,
}

#[derive(Debug, Clone)]
pub struct Reservation {
    pub owner: u64,
    pub res_id: u64,
    pub epoch: u64,
    pub amount: u64,
    pub venue: u8,
    pub side: u8,
    pub trigger_price: u64,
    pub target_market: u64,
    pub status: u8, // 0 open, 1 settled
}

#[derive(Debug)]
pub struct World {
    pub vault: Vault,
    pub res: BTreeMap<u64, Reservation>,
}

impl World {
    pub fn new(authority: u64) -> Self {
        World { vault: Vault { authority, epoch: 0, balance: 0 }, res: BTreeMap::new() }
    }

    pub fn deposit(&mut self, amount: u64) -> Result<(), Err> {
        if amount == 0 {
            return Err(Err::ZeroAmount);
        }
        self.vault.balance = self.vault.balance.checked_add(amount).ok_or(Err::InsufficientFunds)?;
        Ok(())
    }

    pub fn reserve(
        &mut self,
        owner: u64,
        res_id: u64,
        amount: u64,
        venue: u8,
        side: u8,
        trigger: u64,
        target_market: u64,
    ) -> Result<(), Err> {
        if amount == 0 {
            return Err(Err::ZeroAmount);
        }
        if venue > 1 {
            return Err(Err::BadMarket);
        }
        if side > 1 {
            return Err(Err::BadSide);
        }
        if venue == 0 && target_market == 0 {
            return Err(Err::BadMarket);
        }
        if owner != self.vault.authority {
            return Err(Err::NotAuthority);
        }
        if self.res.contains_key(&res_id) {
            return Err(Err::AlreadySettled);
        }
        self.res.insert(res_id, Reservation {
            owner,
            res_id,
            epoch: self.vault.epoch,
            amount,
            venue,
            side,
            trigger_price: trigger,
            target_market,
            status: 0,
        });
        Ok(())
    }

    /// Atomic settle. Sequential calls model same-slot serialization: the first
    /// bumps the epoch, so a second settle of any other open shot fails InvalidEpoch.
    pub fn settle(&mut self, res_id: u64, price: u64, venue: u8) -> Result<(), Err> {
        let r = self.res.get(&res_id).ok_or(Err::AlreadySettled)?.clone();
        if r.status != 0 {
            return Err(Err::AlreadySettled);
        }
        if r.epoch != self.vault.epoch {
            return Err(Err::InvalidEpoch);
        }
        if r.venue != venue {
            return Err(Err::WrongVenue);
        }
        if price < r.trigger_price {
            return Err(Err::TriggerNotMet);
        }
        if self.vault.balance < r.amount {
            return Err(Err::InsufficientFunds);
        }
        self.vault.balance -= r.amount;
        self.vault.epoch = self.vault.epoch.checked_add(1).ok_or(Err::InvalidEpoch)?;
        self.res.get_mut(&res_id).unwrap().status = 1;
        Ok(())
    }

    /// Count stale shots (epoch < vault.epoch) whose rent can be reclaimed.
    pub fn reclaim_rent(&self, owner: u64) -> u64 {
        self.res.values().filter(|r| r.epoch < self.vault.epoch && r.owner == owner).count() as u64
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn funded() -> World {
        let mut w = World::new(1);
        w.deposit(500).unwrap();
        w
    }

    #[test]
    fn deposit_zero_rejected() {
        let mut w = World::new(1);
        assert_eq!(w.deposit(0), Err(Err::ZeroAmount));
    }

    #[test]
    fn reserve_requires_authority() {
        let mut w = funded();
        assert_eq!(w.reserve(2, 1, 100, 0, 0, 0, 1), Err(Err::NotAuthority));
    }

    #[test]
    fn reserve_zero_and_bad_market_rejected() {
        let mut w = funded();
        assert_eq!(w.reserve(1, 1, 0, 0, 0, 0, 1), Err(Err::ZeroAmount));
        assert_eq!(w.reserve(1, 1, 100, 2, 0, 0, 1), Err(Err::BadMarket));
        assert_eq!(w.reserve(1, 1, 100, 0, 2, 0, 1), Err(Err::BadSide));
        assert_eq!(w.reserve(1, 1, 100, 0, 0, 0, 0), Err(Err::BadMarket));
    }

    #[test]
    fn same_slot_race_exactly_one_winner() {
        let mut w = funded();
        w.reserve(1, 1, 500, 0, 1, 100, 7).unwrap();
        w.reserve(1, 2, 500, 1, 0, 100, 0).unwrap();
        let a = w.settle(1, 200, 0);
        let b = w.settle(2, 200, 1);
        assert_eq!(a, Ok(()));
        assert_eq!(b, Err(Err::InvalidEpoch));
        assert_eq!(w.vault.epoch, 1);
        assert_eq!(w.vault.balance, 0);
    }

    #[test]
    fn double_settle_same_shot_rejected() {
        let mut w = funded();
        w.reserve(1, 1, 500, 0, 1, 100, 7).unwrap();
        w.settle(1, 200, 0).unwrap();
        assert_eq!(w.settle(1, 200, 0), Err(Err::AlreadySettled));
    }

    #[test]
    fn trigger_not_met_blocks_settle() {
        let mut w = funded();
        w.reserve(1, 1, 500, 0, 1, 100, 7).unwrap();
        assert_eq!(w.settle(1, 99, 0), Err(Err::TriggerNotMet));
        assert_eq!(w.vault.epoch, 0);
    }

    #[test]
    fn settle_unknown_shot_rejected() {
        let mut w = funded();
        assert_eq!(w.settle(99, 999, 0), Err(Err::AlreadySettled));
    }

    #[test]
    fn cannot_overspend_vault() {
        let mut w = World::new(1);
        w.deposit(100).unwrap();
        w.reserve(1, 1, 500, 0, 1, 0, 7).unwrap(); // reserve more than balance
        assert_eq!(w.settle(1, 0, 0), Err(Err::InsufficientFunds));
    }

    #[test]
    fn one_winner_invalidates_the_rest_at_scale() {
        let mut w = funded();
        for id in 1..=10 {
            w.reserve(1, id, 500, (id % 2) as u8, 1, 50, 7).unwrap();
        }
        w.settle(3, 100, 1).unwrap();
        for id in 1..=10 {
            if id != 3 {
                assert_eq!(w.settle(id, 100, (id % 2) as u8), Err(Err::InvalidEpoch));
            }
        }
        assert_eq!(w.vault.epoch, 1);
        assert_eq!(w.reclaim_rent(1), 10); // all 10 shots are stale after one wins
    }

    #[test]
    fn reclaim_counts_all_stale() {
        // settle() marks (does not close) the winner, so its account is also
        // stale (epoch < vault.epoch) and reclaimed alongside the open losers.
        let mut w = funded();
        w.reserve(1, 1, 500, 0, 1, 0, 7).unwrap();
        w.reserve(1, 2, 500, 0, 0, 0, 7).unwrap();
        w.settle(1, 0, 0).unwrap();
        assert_eq!(w.reclaim_rent(1), 2); // both shots are stale after the epoch bump
    }

    #[test]
    fn epoch_monotonic_across_many_winners() {
        let mut w = World::new(1);
        w.deposit(1000).unwrap();
        for id in 1..=5 {
            w.reserve(1, id, 100, 0, 1, 0, 7).unwrap();
            w.settle(id, 0, 0).unwrap(); // each wins in its own slot
        }
        assert_eq!(w.vault.epoch, 5);
        assert_eq!(w.vault.balance, 500);
    }

    #[test]
    fn deterministic() {
        let run = || {
            let mut w = funded();
            w.reserve(1, 1, 500, 0, 1, 100, 7).unwrap();
            w.reserve(1, 2, 500, 0, 0, 100, 7).unwrap();
            let _ = w.settle(1, 200, 0);
            let _ = w.settle(2, 200, 0);
            (w.vault.epoch, w.vault.balance)
        };
        assert_eq!(run(), run());
    }

    #[test]
    fn conservation_settled_never_exceeds_deposits() {
        let mut w = World::new(1);
        w.deposit(300).unwrap();
        for id in 1..=8 {
            let _ = w.reserve(1, id, 300, 0, 1, 0, 7);
        }
        let mut settled = 0u64;
        for id in 1..=8 {
            if w.settle(id, 0, 0).is_ok() {
                settled += 300;
            }
        }
        assert!(settled <= 300, "settled {settled} exceeds deposit 300");
    }

    #[test]
    fn deposit_overflow_rejected() {
        let mut w = World::new(1);
        w.deposit(u64::MAX).unwrap();
        assert_eq!(w.deposit(1), Err(Err::InsufficientFunds));
    }

    #[test]
    fn reservations_are_stamped_with_current_epoch() {
        let mut w = funded();
        w.reserve(1, 1, 500, 0, 1, 0, 7).unwrap();
        w.settle(1, 0, 0).unwrap(); // epoch -> 1
        // A new reservation after a win is stamped epoch 1 and can settle.
        w.deposit(500).unwrap();
        w.reserve(1, 2, 500, 0, 1, 0, 7).unwrap();
        assert_eq!(w.res.get(&2).unwrap().epoch, 1);
        assert_eq!(w.settle(2, 0, 0), Ok(()));
        assert_eq!(w.vault.epoch, 2);
    }

    #[test]
    fn two_authorities_are_isolated() {
        let mut a = World::new(1);
        let mut b = World::new(2);
        a.deposit(500).unwrap();
        b.deposit(500).unwrap();
        a.reserve(1, 1, 500, 0, 1, 0, 7).unwrap();
        b.reserve(2, 1, 500, 0, 1, 0, 7).unwrap();
        a.settle(1, 0, 0).unwrap();
        b.settle(1, 0, 0).unwrap();
        assert_eq!(a.vault.epoch, 1);
        assert_eq!(b.vault.epoch, 1); // independent vaults, independent epochs
    }
}
