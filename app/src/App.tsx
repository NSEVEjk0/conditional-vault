import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Keypair } from '@solana/web3.js';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import { PmAmmClient, SWAP_FEE_BPS, estimateSwapOutput, i80f48ToNumber, priceFromReserves } from '@pm-amm/sdk';
import {
  DISC,
  PM_AMM_PROGRAM_ID,
  PROGRAM_ID,
  PROTOCOL_DAO,
  SHOT_COUNT,
  SOLSCAN,
  USDC_MINT,
} from './lib/constants';
import {
  MARKET_SEEDS,
  marketByKey,
  type MarketSeed,
} from './lib/markets';
import { SHOTS, type ShotTemplate } from './lib/shots';
import {
  batchReserveIx,
  depositIx,
  initializeIx,
  loadVaultSnapshot,
  reclaimRentIx,
  reservationPda,
  settleIx,
  settlePredictIx,
  vaultPda,
  type ReservationState,
  type VaultSnapshot,
  type VaultState,
} from './lib/vault';
import {
  connection,
  ensureFunded,
  exportBurner,
  getBalances,
  importBurner,
  loadOrCreateBurner,
  resetBurner,
  sendTx,
  userUsdcAta,
  type Balances,
} from './lib/wallet';
import { bps, shortKey, usd } from './lib/format';
import { LogoMark } from './components/Logo';

type MarketLive = {
  yesProbability: number;
  reserveYes: number;
  reserveNo: number;
  lEff: number;
  endTs: number;
};

type Activity = {
  id: number;
  title: string;
  detail: string;
  signature?: string;
  tone: 'good' | 'warn' | 'info';
};

type Toast = { id: number; text: string; tone: 'good' | 'warn' | 'info' } | null;

const SHOT_IDS = SHOTS.map((s) => s.id);
const DEFAULT_AMOUNT = 500;

export default function App() {
  const [keypair, setKeypair] = useState<Keypair | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [vault, setVault] = useState<VaultSnapshot | null>(null);
  const [selected, setSelected] = useState<number[]>(SHOT_IDS);
  const [amount, setAmount] = useState(DEFAULT_AMOUNT);

  const [busy, setBusy] = useState<string | null>('Booting demo wallet');
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [shotSignatures, setShotSignatures] = useState<Record<number, string>>({});
  const [autoTrigger, setAutoTrigger] = useState(false);
  const [markets, setMarkets] = useState<Record<string, MarketLive>>({});
  const [walletOpen, setWalletOpen] = useState(false);
  const [importValue, setImportValue] = useState('');
  const booted = useRef(false);
  const autoSettled = useRef<Set<number>>(new Set());
  const settleRef = useRef<((sh: ShotTemplate) => Promise<void>) | null>(null);
  const liveRef = useRef<{ autoTrigger: boolean; vaultState: VaultState | null; reservations: Record<number, ReservationState | null>; keypair: Keypair | null }>({ autoTrigger: false, vaultState: null, reservations: {}, keypair: null });
  const activityId = useRef(1);

  const pmClient = useMemo(
    () => PmAmmClient.readOnly(connection, PM_AMM_PROGRAM_ID, USDC_MINT),
    [],
  );

  const notify = useCallback((text: string, tone: 'good' | 'warn' | 'info' = 'info') => {
    setToast({ id: Date.now(), text, tone });
    window.setTimeout(() => setToast((cur) => (cur && cur.text === text ? null : cur)), 5200);
  }, []);

  const log = useCallback((title: string, detail: string, signature?: string, tone: 'good' | 'warn' | 'info' = 'info') => {
    setActivity((prev) => [
      { id: activityId.current++, title, detail, signature, tone },
      ...prev,
    ].slice(0, 12));
  }, []);

  const refreshBalances = useCallback(async (kp: Keypair) => {
    const next = await getBalances(kp.publicKey);
    setBalances(next);
    return next;
  }, []);

  const refreshVault = useCallback(async (kp: Keypair) => {
    const next = await loadVaultSnapshot(kp.publicKey, SHOT_IDS);
    setVault(next);
    return next;
  }, []);

  const loadMarkets = useCallback(async () => {
    const infos = await connection.getMultipleAccountsInfo(
      MARKET_SEEDS.map((seed) => new PublicKey(seed.market)),
      'confirmed',
    );
    const entries = MARKET_SEEDS.map((seed, index) => {
      try {
        const info = infos[index];
        if (!info) throw new Error(`market not found: ${seed.key}`);
        // One batched RPC read keeps the public devnet endpoint under its rate limit.
        const m = pmClient.program.coder.accounts.decode('market', info.data) as any;
        const endTs = Number(m.endTs.toString());
        const now = Math.floor(Date.now() / 1000);
        const lZero = i80f48ToNumber(m.lZero);
        const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
        const reserveYes = i80f48ToNumber(m.reserveYes);
        const reserveNo = i80f48ToNumber(m.reserveNo);
        const price = priceFromReserves(reserveYes, reserveNo, lEff);
        return [seed.key, {
          yesProbability: Number.isFinite(price) ? price * 100 : seed.yesProbability,
          reserveYes,
          reserveNo,
          lEff,
          endTs,
        }] as const;
      } catch {
        return [seed.key, {
          yesProbability: seed.yesProbability,
          reserveYes: 0,
          reserveNo: 0,
          lEff: 0,
          endTs: 0,
        }] as const;
      }
    });
    setMarkets(Object.fromEntries(entries));
  }, [pmClient]);

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    const kp = loadOrCreateBurner();
    setKeypair(kp);
    (async () => {
      try {
        const funded = await ensureFunded(kp.publicKey);
        setBalances(funded.balances);
        if (funded.faucetSignature || funded.solSignature) {
          log('Demo wallet ready', `${funded.balances.usdc.toFixed(2)} mUSDC · ${funded.balances.sol.toFixed(3)} SOL`, funded.faucetSignature || funded.solSignature, 'good');
        }
        await refreshVault(kp);
        await loadMarkets();
      } catch (e: any) {
        setError(e?.message || 'Could not boot the demo wallet');
      } finally {
        setBusy(null);
      }
    })();
  }, [loadMarkets, log, refreshVault]);

  useEffect(() => {
    if (!keypair) return;
    const timer = window.setInterval(() => {
      refreshVault(keypair).catch(() => undefined);
      refreshBalances(keypair).catch(() => undefined);
    }, 20_000);
    const marketTimer = window.setInterval(() => loadMarkets().catch(() => undefined), 45_000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(marketTimer);
    };
  }, [keypair, loadMarkets, refreshBalances, refreshVault]);

  // Keeper: when enabled, auto-settles the first live prediction shot that clears its trigger.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const { autoTrigger: on, vaultState: vs, reservations: res, keypair: kp } = liveRef.current;
      if (!on || !vs || !kp) return;
      const id = Object.keys(res)
        .map(Number)
        .find((rid) => {
          const r = res[rid];
          const shot = SHOTS.find((sh) => sh.id === rid);
          return Boolean(r) && r!.status === 0 && r!.epoch === vs.epoch && shot?.kind === 'predict' && !autoSettled.current.has(rid);
        });
      if (id === undefined) return;
      const shot = SHOTS.find((sh) => sh.id === id);
      if (!shot) return;
      autoSettled.current.add(id);
      void settleRef.current?.(shot);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, []);

  const vaultState = vault?.vault ?? null;
  const reservations = vault?.reservations ?? {};
  liveRef.current = { autoTrigger, vaultState, reservations, keypair };
  const vaultBalance = vault?.vaultBalance ?? 0n;
  const bankroll = Number(vaultBalance) / 1_000_000;
  const reservationAmounts = Object.values(reservations)
    .filter((r): r is ReservationState => Boolean(r))
    .map((r) => Number(r.amount) / 1_000_000);
  const shotAmount = bankroll > 0 ? bankroll : reservationAmounts.length ? Math.max(...reservationAmounts) : amount;
  const coverage = shotAmount * (selected.length || SHOT_COUNT);
  const activeShots = vaultState
    ? Object.values(reservations).filter((r) => r && r.status === 0 && r.epoch === vaultState.epoch).length
    : 0;
  const wonShots = Object.values(reservations).filter((r) => r?.status === 1).length;
  const staleShots = vaultState
    ? (Object.values(reservations).filter((r) => r && r.status === 0 && r.epoch < vaultState.epoch) as ReservationState[])
    : [];
  const hasOpenShots = activeShots > 0;
  const armedIds = new Set(
    Object.values(reservations)
      .filter((r): r is ReservationState => Boolean(r) && r!.status === 0 && r!.epoch === vaultState?.epoch)
      .map((r) => Number(r.resId)),
  );
  const confirmedWon = wonShots > 0;

  const toggleShot = (id: number) => {
    if (hasOpenShots) return;
    setSelected((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].sort((a, b) => a - b));
  };

  async function handleFund() {
    if (!keypair || !balances) return;
    if (amount <= 0) return notify('Enter a deposit amount', 'warn');
    if (balances.usdcRaw < BigInt(Math.round(amount * 1_000_000))) {
      return notify('Not enough mUSDC. Use the faucet button below.', 'warn');
    }
    setBusy(vaultState ? 'Depositing mUSDC' : 'Creating vault');
    try {
      const ixs: TransactionInstruction[] = [];
      if (!vaultState) ixs.push(initializeIx(keypair.publicKey));
      ixs.push(depositIx(keypair.publicKey, BigInt(Math.round(amount * 1_000_000))));
      const sig = await sendTx(keypair, ixs, { computeUnits: 500_000 });
      log(vaultState ? 'Vault topped up' : 'Vault created', vaultState ? `${usd(amount)} added to your single collateral.` : `${usd(amount)} deposited into the new vault.`, sig, 'good');
      notify(`${usd(amount)} deposit is live`, 'good');
      await Promise.all([refreshVault(keypair), refreshBalances(keypair)]);
    } catch (e: any) {
      notify(cleanError(e), 'warn');
    } finally {
      setBusy(null);
    }
  }

  async function handleArm() {
    if (!keypair || !vaultState) return;
    if (selected.length === 0) return notify('Select at least one shot', 'warn');
    if (vaultBalance <= 0n) return notify('Fund the vault before arming shots', 'warn');
    if (hasOpenShots) return notify('Shots are already live. Settle or reclaim them first.', 'warn');
    if (staleShots.length > 0) return notify('Reclaim the dead tickets before arming a new epoch.', 'warn');
    setBusy('Arming shots in one signature');
    try {
      const shots = SHOTS.filter((s) => selected.includes(s.id));
      const ix = batchReserveIx(keypair.publicKey, new PublicKey(vaultState.address), shots, vaultBalance);
      const sig = await sendTx(keypair, [ix], { computeUnits: 550_000 });
      log(`${shots.length} shots armed`, `${usd(Number(vaultBalance) / 1_000_000)} backs every shot. One signature, one epoch.`, sig, 'good');
      notify(`${shots.length} shots armed — one signature`, 'good');
      await refreshVault(keypair);
    } catch (e: any) {
      notify(cleanError(e), 'warn');
    } finally {
      setBusy(null);
    }
  }

  async function handleSettle(shot: ShotTemplate) {
    if (!keypair || !vaultState) return;
    const reservation = reservations[shot.id];
    if (!reservation) return notify('This shot is not armed', 'warn');
    setBusy(`Settling shot #${shot.id}`);
    try {
      let sig: string;
      if (shot.kind === 'predict') {
        const market = marketByKey(shot.marketKey!);
        const live = markets[shot.marketKey!];
        await ensureOutcomeAccounts(keypair, vaultState, market);
        const minOutput = computeMinOutput(reservation, live ?? null);
        const price = BigInt(Math.max(shot.trigger, Math.round((live?.yesProbability ?? 0) * 100)));
        sig = await sendTx(
          keypair,
          [settlePredictIx({
            vault: vaultState,
            reservation,
            authority: keypair.publicKey,
            marketKey: shot.marketKey!,
            minOutput,
            price,
          })],
          { computeUnits: 1_400_000 },
        );
      } else {
        sig = await sendTx(
          keypair,
          [settleIx(vaultState, reservation, keypair.publicKey, BigInt(shot.trigger))],
          { computeUnits: 600_000 },
        );
      }
      setShotSignatures((prev) => ({ ...prev, [shot.id]: sig }));
      const others = activeShots - 1;
      log(
        `Shot #${shot.id} filled`,
        shot.kind === 'predict'
          ? `${shot.name} executed on pm-AMM. ${others} other shots auto-canceled atomically.`
          : `${shot.name}: 5× ${shot.side === 1 ? 'long' : 'short'} opened on ShotStack Perps with ${usd(Number(reservation.amount) / 1_000_000)} margin. ${others} other shots auto-canceled atomically.`,
        sig,
        'good',
      );
      notify(`Shot #${shot.id} filled · ${others} auto-canceled`, 'good');
      await Promise.all([refreshVault(keypair), refreshBalances(keypair)]);
    } catch (e: any) {
      notify(cleanError(e), 'warn');
    } finally {
      setBusy(null);
    }
  }

  settleRef.current = handleSettle;

  async function ensureOutcomeAccounts(kp: Keypair, v: VaultState, market: MarketSeed) {
    const yesMint = new PublicKey(market.yesMint);
    const noMint = new PublicKey(market.noMint);
    const vault = new PublicKey(v.address);
    const creator = new PublicKey(market.authority);
    const accounts = [
      { address: getAssociatedTokenAddressSync(yesMint, kp.publicKey), mint: yesMint, owner: kp.publicKey, offCurve: false },
      { address: getAssociatedTokenAddressSync(noMint, kp.publicKey), mint: noMint, owner: kp.publicKey, offCurve: false },
      { address: getAssociatedTokenAddressSync(yesMint, vault, true), mint: yesMint, owner: vault, offCurve: true },
      { address: getAssociatedTokenAddressSync(noMint, vault, true), mint: noMint, owner: vault, offCurve: true },
      { address: getAssociatedTokenAddressSync(USDC_MINT, creator), mint: USDC_MINT, owner: creator, offCurve: false },
      { address: getAssociatedTokenAddressSync(USDC_MINT, PROTOCOL_DAO, true), mint: USDC_MINT, owner: PROTOCOL_DAO, offCurve: true },
    ];
    const infos = await connection.getMultipleAccountsInfo(accounts.map((a) => a.address), 'confirmed');
    const missing = accounts.filter((_, i) => !infos[i]);
    if (missing.length === 0) return;
    await sendTx(
      kp,
      missing.map((a) => createAssociatedTokenAccountIdempotentInstruction(kp.publicKey, a.address, a.owner, a.mint)),
      { computeUnits: 400_000 },
    );
  }

  function computeMinOutput(reservation: ReservationState, live: MarketLive | null): bigint {
    if (!live || live.lEff <= 0 || live.reserveYes <= 0 || live.reserveNo <= 0) return 0n;
    const side = reservation.side === 1 ? 'yes' : 'no';
    // pm-AMM math, reserves, and swap amounts are all raw 6-decimal units.
    const quote = estimateSwapOutput(live.reserveYes, live.reserveNo, live.lEff, Number(reservation.amount), side);
    if (!Number.isFinite(quote.output) || quote.output <= 0) return 0n;
    // The SDK quote is gross: pm-AMM deducts SWAP_FEE_BPS (2%) from swap output.
    // Keep a further 2% buffer for any drift between the quote and execution.
    const net = quote.output * (1 - SWAP_FEE_BPS / 10_000) * 0.98;
    return BigInt(Math.max(0, Math.floor(net)));
  }

  async function handleReclaim() {
    if (!keypair || !vaultState || staleShots.length === 0) return;
    setBusy('Reclaiming ticket rent');
    try {
      const stale = staleShots.map((r) => new PublicKey(r.address));
      const sig = await sendTx(
        keypair,
        [reclaimRentIx(keypair.publicKey, new PublicKey(vaultState.address), stale)],
        { computeUnits: 500_000 },
      );
      log('Rent reclaimed', `${stale.length} stale ticket accounts closed; SOL returned to your wallet.`, sig, 'good');
      notify(`${stale.length} dead tickets closed`, 'good');
      await Promise.all([refreshVault(keypair), refreshBalances(keypair)]);
    } catch (e: any) {
      notify(cleanError(e), 'warn');
    } finally {
      setBusy(null);
    }
  }

  async function handleFaucet() {
    if (!keypair) return;
    setBusy('Requesting demo funds');
    try {
      const funded = await ensureFunded(keypair.publicKey);
      setBalances(funded.balances);
      log('Faucet claimed', 'Fresh devnet mUSDC and SOL are in the demo wallet.', funded.faucetSignature || funded.solSignature, 'good');
      notify('Demo funds refreshed', 'good');
    } catch (e: any) {
      notify(cleanError(e), 'warn');
    } finally {
      setBusy(null);
    }
  }

  async function runGuidedDemo() {
    if (!keypair) return;
    setBusy('Running the demo');
    try {
      const funded = await ensureFunded(keypair.publicKey);
      setBalances(funded.balances);
      let snap: any = await loadVaultSnapshot(keypair.publicKey, SHOT_IDS);
      setVault(snap);
      const depositAmt = Math.min(amount || 500, funded.balances.usdc);
      if (!snap?.vault) {
        if (depositAmt <= 0) throw new Error('No mUSDC yet — the faucet is replenishing.');
        const sig = await sendTx(keypair, [initializeIx(keypair.publicKey), depositIx(keypair.publicKey, BigInt(Math.round(depositAmt * 1e6)))], { computeUnits: 500_000 });
        log('Demo · vault created', `${usd(depositAmt)} deposited into a non-custodial vault.`, sig, 'good');
        snap = await loadVaultSnapshot(keypair.publicKey, SHOT_IDS);
        setVault(snap);
      }
      const vs = snap?.vault;
      if (!vs) throw new Error('Vault not found after deposit');
      if (snap.vaultBalance <= 0n) throw new Error('Vault is empty — deposit first.');
      const shots = SHOTS.filter((sh) => selected.includes(sh.id));
      if (shots.length === 0) throw new Error('Select at least one shot');
      const armSig = await sendTx(keypair, [batchReserveIx(keypair.publicKey, new PublicKey(vs.address), shots, snap.vaultBalance)], { computeUnits: 550_000 });
      log('Demo · shots armed', `${shots.length} shots armed with one signature.`, armSig, 'good');
      snap = await loadVaultSnapshot(keypair.publicKey, SHOT_IDS);
      setVault(snap);
      const pred = shots.find((sh) => sh.kind === 'predict');
      if (pred && snap?.reservations?.[pred.id]) {
        const reservation = snap.reservations[pred.id]!;
        const market = marketByKey(pred.marketKey!);
        const live = markets[pred.marketKey!];
        await ensureOutcomeAccounts(keypair, vs, market);
        const minOutput = computeMinOutput(reservation, live ?? null);
        const price = BigInt(Math.max(pred.trigger, Math.round((live?.yesProbability ?? 0) * 100)));
        const setSig = await sendTx(keypair, [settlePredictIx({ vault: vs, reservation, authority: keypair.publicKey, marketKey: pred.marketKey!, minOutput, price })], { computeUnits: 1_400_000 });
        setShotSignatures((prev) => ({ ...prev, [pred.id]: setSig }));
        log('Demo · shot settled', `${pred.name} settled via pm-AMM; the rest auto-canceled.`, setSig, 'good');
        snap = await loadVaultSnapshot(keypair.publicKey, SHOT_IDS);
        setVault(snap);
      }
      const stale = (Object.values(snap?.reservations ?? {}) as ReservationState[]).filter((r) => Boolean(r) && r.status === 0 && r.epoch < (snap?.vault?.epoch ?? 0n));
      if (stale.length > 0) {
        const rSig = await sendTx(keypair, [reclaimRentIx(keypair.publicKey, new PublicKey(snap!.vault!.address), stale.map((r) => new PublicKey(r.address)))], { computeUnits: 500_000 });
        log('Demo · rent reclaimed', `${stale.length} dead tickets closed.`, rSig, 'good');
        snap = await loadVaultSnapshot(keypair.publicKey, SHOT_IDS);
        setVault(snap);
      }
      await refreshBalances(keypair);
      notify('Demo complete — one deposit, ten shots, one winner.', 'good');
    } catch (e: any) {
      notify(cleanError(e), 'warn');
    } finally {
      setBusy(null);
    }
  }

  function handleReset() {
    const kp = resetBurner();
    setKeypair(kp);
    setVault(null);
    setSelected(SHOT_IDS);
    setActivity([]);
    setShotSignatures({});
    setBusy('Creating fresh demo wallet');
    setWalletOpen(false);
    (async () => {
      try {
        const funded = await ensureFunded(kp.publicKey);
        setBalances(funded.balances);
        await Promise.all([refreshVault(kp), loadMarkets()]);
      } catch (e: any) {
        notify(cleanError(e), 'warn');
      } finally {
        setBusy(null);
      }
    })();
  }

  function handleImport() {
    try {
      const kp = importBurner(importValue);
      setKeypair(kp);
      setVault(null);
      setShotSignatures({});
      setWalletOpen(false);
      setBusy('Loading imported wallet');
      (async () => {
        try {
          setBalances(await getBalances(kp.publicKey));
          await Promise.all([refreshVault(kp), loadMarkets()]);
        } catch (e: any) {
          notify(cleanError(e), 'warn');
        } finally {
          setBusy(null);
        }
      })();
    } catch {
      notify('That is not a valid base58 secret key', 'warn');
    }
  }

  const walletKey = keypair?.publicKey.toBase58() ?? '';
  const solBalance = balances?.sol ?? 0;
  const usdcBalance = balances?.usdc ?? 0;
  const phase = error ? 'error' : busy && !balances ? 'loading' : 'ready';

  return (
    <div className="app-shell">
      <a className="skip-link" href="#shot-deck">Skip to execution deck</a>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="ShotStack home">
          <span className="brand-mark"><LogoMark size={28} /></span>
          <span className="brand-copy">
            <span className="brand-name">ShotStack <i>DEVNET</i></span>
            <small>Conditional capital</small>
          </span>
        </a>
        <div className="topbar-command" aria-label="Vault status">
          <div className="command-cell">
            <span>Vault balance</span>
            <b>{vaultState ? usd(bankroll, 2) : 'Not funded'}</b>
          </div>
          <span className="command-divider" aria-hidden="true" />
          <div className="command-cell command-epoch">
            <span>Epoch nonce</span>
            <b className={`state-chip ${vaultState ? 'on' : ''}`}>
              {vaultState ? `EPOCH ${vaultState.epoch.toString()}` : 'EPOCH —'}
            </b>
          </div>
          <a className="devnet-pill" href={SOLSCAN.account(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">
            <span /> DEVNET LIVE
          </a>
        </div>
        <div className="topbar-right">
          <button className="faucet-button" onClick={handleFaucet} disabled={!!busy || !keypair}>
            <span>+</span> Faucet / setup
          </button>
          <button className="wallet-chip" onClick={() => setWalletOpen((v) => !v)}>
            <span className="wallet-dot" />
            <span className="wallet-address">{keypair ? shortKey(walletKey) : 'Booting'}</span>
            <b>{usdcBalance.toFixed(2)} mUSDC</b>
          </button>
        </div>
      </header>

      {walletOpen && (
        <div className="wallet-panel">
          <div className="wallet-panel-head">
            <div>
              <span className="eyebrow">Connected wallet · self-custodied</span>
              <strong>{keypair ? shortKey(walletKey, 7) : '…'}</strong>
            </div>
            <button className="icon-button" onClick={() => setWalletOpen(false)}>×</button>
          </div>
          <div className="mini-stats">
            <div><span>SOL</span><b>{solBalance.toFixed(3)}</b></div>
            <div><span>mUSDC</span><b>{usdcBalance.toFixed(2)}</b></div>
          </div>
          <div className="wallet-actions">
            <button className="ghost-button" onClick={handleFaucet} disabled={!!busy}>Claim demo funds</button>
            <button className="ghost-button" onClick={() => keypair && navigator.clipboard.writeText(exportBurner(keypair)).then(() => notify('Secret key copied', 'good'))}>Copy secret</button>
            <button className="ghost-button danger" onClick={handleReset}>New wallet</button>
          </div>
          <div className="import-row">
            <input value={importValue} onChange={(e) => setImportValue(e.target.value)} placeholder="Import base58 secret" />
            <button onClick={handleImport}>Import</button>
          </div>
          <p className="wallet-note">Devnet only. The burner is the intentional one-click starter wallet; import any base58 key below if you want to test an external wallet.</p>
        </div>
      )}

      <main id="top">
        <section className="hero">
          <div className="hero-copy">
            <span className="eyebrow hero-eyebrow"><span className="live-dot" /> SOLANA PERPS · PREDICTION MARKETS</span>
            <h1>One deposit.<br /><em>Ten shots.</em><br />One winner.</h1>
            <p className="hero-lede">
              One deposit backs ten conditional perp limits and pm-AMM positions at once.
              The first to trigger settles against the collateral and invalidates every rival
              order in the same transaction. No operator. No split collateral.
            </p>
            <div className="hero-proof">
              <div><span>Capital required</span><b>{usd(shotAmount || amount, 2)}</b></div>
              <div><span>Conditional firepower</span><b>{usd(coverage, 2)}</b></div>
              <div><span>Execution slots</span><b className="emerald-text">Exactly 1</b></div>
            </div>
            <div className="hero-actions">
              <button className="primary-button" onClick={runGuidedDemo} disabled={!!busy}>Run the 30-second demo <span aria-hidden="true">→</span></button>
              <a className="ghost-button" href="#shot-deck">See the shot deck</a>
            </div>
          </div>

          <aside className="bankroll-card">
            <div className="card-topline">
              <span className="eyebrow">Collateral account</span>
              <span className="account-mode"><i /> NON-CUSTODIAL</span>
            </div>
            <div className="balance-display">
              <span>$</span>
              <strong>{bankroll.toFixed(2)}</strong>
              <small>mUSDC</small>
            </div>
            <p className="balance-note">
              {bankroll > 0
                ? 'One deposit. Every selected shot reserves the full amount conditionally.'
                : vaultState
                  ? 'The collateral was deployed. Reclaim dead tickets, then deposit again.'
                  : 'Create your non-custodial vault to start stacking shots.'}
            </p>
            <div className="amount-row">
              <div className="amount-input">
                <span>$</span>
                <input
                  type="number"
                  min={1}
                  value={amount}
                  max={500}
                  onChange={(e) => setAmount(Math.min(500, Math.max(1, Number(e.target.value) || 0)))}
                  disabled={hasOpenShots}
                />
              </div>
              <div className="quick-amounts">
                {[100, 250, 500].map((n) => (
                  <button key={n} onClick={() => setAmount(n)} disabled={hasOpenShots} className={amount === n ? 'active' : ''}>${n}</button>
                ))}
              </div>
            </div>
            <button className="primary-button full" onClick={handleFund} disabled={!!busy || hasOpenShots || !balances}>
              {busy && !vaultState ? busy : vaultState ? `Deposit $${amount}` : `Create vault + deposit $${amount}`}
            </button>
            <div className="wallet-line">
              <span>Wallet {keypair ? shortKey(walletKey) : '…'}</span>
              <span>{usdcBalance.toFixed(2)} mUSDC available</span>
            </div>
          </aside>
        </section>


        <section className="section story-section" aria-label="What ShotStack is">
          <div className="section-head">
            <div>
              <span className="eyebrow">WHAT IT IS</span>
              <h2>One deposit becomes ten conditional trades.</h2>
            </div>
          </div>
          <div className="story-grid">
            <div className="story-card">
              <span className="eyebrow">DESCRIPTION</span>
              <p>ShotStack is a non-custodial conditional-capital vault for Solana perps and prediction markets. Put one mUSDC deposit behind up to ten conditional orders — perp-limit triggers and pm-AMM event bets — and let the first trigger settle atomically. The vault epoch advances and every rival reservation is invalidated in the same transaction.</p>
            </div>
            <div className="story-card story-problem">
              <span className="eyebrow">THE PROBLEM</span>
              <p>Conditional orders lock capital in isolation. A trader with $500 can place one $500 order or split it into ten $50 orders — either way the money is trapped per position, and across venues nothing guarantees only one condition fires. ShotStack keeps the capital in one vault and enforces strict mutual exclusion on-chain, so $500 can express ten simultaneous conditions without risking ten times the capital.</p>
            </div>
          </div>
        </section>

        <section className="meter-section" aria-label="Winner-take-all execution visualizer">
          <div className="meter-head">
            <div>
              <span className="eyebrow">1-of-{selected.length || SHOT_COUNT} WINNER-TAKE-ALL</span>
              <h2>{activeShots > 0 ? `${activeShots} live shots backing ${usd(shotAmount)}` : `${selected.length} shots staged`}</h2>
            </div>
            <div className="meter-stats">
              <span><i className="dot live" /> {activeShots} live</span>
              <span><i className="dot won" /> {wonShots} filled</span>
              <span><i className="dot dead" /> {staleShots.length} stale</span>
            </div>
          </div>
          <div className="meter-track" style={{ gridTemplateColumns: `repeat(${SHOT_COUNT}, 1fr)` }}>
            {SHOTS.map((shot) => {
              const r = reservations[shot.id];
              const state = r?.status === 1 && r.epoch < (vaultState?.epoch ?? 0n)
                ? 'won'
                : r && vaultState && r.epoch < vaultState.epoch
                  ? 'dead'
                  : selected.includes(shot.id)
                    ? (armedIds.has(shot.id) ? 'live' : 'armed')
                    : 'idle';
              return <span key={shot.id} className={`meter-block ${state}`} title={`Shot #${shot.id}`} />;
            })}
          </div>
          <div className="meter-foot">
            <span>One deposit. Ten conditional orders. One epoch can settle.</span>
            {staleShots.length > 0 && (
              <button className="reclaim-button" onClick={handleReclaim} disabled={!!busy}>
                Reclaim rent · {staleShots.length} tickets
              </button>
            )}
          </div>
        </section>

        <section className="section shots-section" id="shot-deck">
          <div className="section-head">
            <div>
              <span className="eyebrow">SHOT DECK</span>
              <h2>Choose the outcomes. Stack the collateral.</h2>
            </div>
            <div className="section-side">{selected.length} / {SHOT_COUNT} selected</div>
          </div>

          <div className="shots-grid">
            {SHOTS.map((shot) => {
              const r = reservations[shot.id];
              const live = shot.marketKey ? markets[shot.marketKey] : null;
              const status = r?.status === 1
                ? (r.epoch < (vaultState?.epoch ?? 0n) ? 'won' : 'live')
                : r && vaultState && r.epoch < vaultState.epoch
                  ? 'cancelled'
                  : r
                    ? 'live'
                    : selected.includes(shot.id)
                      ? 'selected'
                      : 'idle';
              return (
                <ShotCard
                  key={shot.id}
                  shot={shot}
                  selected={selected.includes(shot.id)}
                  status={status}
                  locked={hasOpenShots}
                  amount={shotAmount}
                  liveProbability={live?.yesProbability}
                  explorerUrl={shotSignatures[shot.id] ? SOLSCAN.tx(shotSignatures[shot.id]) : undefined}
                  onToggle={() => toggleShot(shot.id)}
                  onSettle={() => handleSettle(shot)}
                  busy={!!busy}
                />
              );
            })}
          </div>

          <div className="arm-bar">
            <div className="arm-copy">
              <span className="eyebrow">READY TO ARM</span>
              <strong>{selected.length} shots × {usd(shotAmount || amount, 2)} conditionally reserved</strong>
              <small>One Solana transaction. One signature. Every reservation is epoch-locked to this collateral.</small>
            </div>
            <div className="arm-actions">
              <label className="keeper-toggle">
                <input type="checkbox" checked={autoTrigger} onChange={(e) => setAutoTrigger(e.target.checked)} />
                <span>Keeper {autoTrigger ? 'watching' : 'off'}</span>
              </label>
              {vaultState && bankroll === 0 && staleShots.length > 0 && (
                <button className="ghost-button" onClick={handleReclaim} disabled={!!busy}>Reclaim first</button>
              )}
              <button className="primary-button" onClick={handleArm} disabled={!!busy || selected.length === 0 || hasOpenShots || staleShots.length > 0 || bankroll === 0}>
                {busy && busy.includes('Arming') ? busy : `Arm ${selected.length} shots in one signature`}
              </button>
            </div>
          </div>
        </section>

        <section className="section lower-grid">
          <div className="activity-card">
            <div className="section-head compact">
              <div>
                <span className="eyebrow">LIVE ACTIVITY</span>
                <h2>What the vault just did.</h2>
              </div>
              <a href={SOLSCAN.account(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer" className="text-link">Program ↗</a>
            </div>
            {activity.length === 0 ? (
              <div className="empty-state">
                <span className="empty-icon">◎</span>
                <strong>Nothing armed yet</strong>
                <p>Fund the vault, pick your shots, and sign once. Activity appears here with Solscan proof.</p>
              </div>
            ) : (
              <div className="activity-list">
                {activity.map((item) => (
                  <div className="activity-item" key={item.id}>
                    <span className={`activity-dot ${item.tone}`} />
                    <div>
                      <strong>{item.title}</strong>
                      <p>{item.detail}</p>
                    </div>
                    {item.signature && <a href={SOLSCAN.tx(item.signature)} target="_blank" rel="noreferrer">View tx ↗</a>}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="how-card">
            <span className="eyebrow">THE PRIMITIVE</span>
            <h2>Capital that waits for any winner.</h2>
            <ol>
              <li><b>01 · Deposit once.</b><span>mUSDC sits in a non-custodial vault owned by your wallet.</span></li>
              <li><b>02 · Reserve every shot.</b><span>Ten PDAs claim the same collateral, stamped with one epoch.</span></li>
              <li><b>03 · First trigger wins.</b><span>The vault bumps its epoch; every rival reservation becomes permanently stale.</span></li>
              <li><b>04 · Reclaim rent.</b><span>Close the dead tickets and recover their SOL rent.</span></li>
            </ol>
            <p className="how-note">Prediction shots execute a real pm-AMM swap; perp-limit shots CPI-open a 5× position on ShotStack Perps. An always-on keeper fires eligible triggers permissionlessly — the same atomic epoch guard protects both.</p>
            <div className="tech-row">
              <span>Anchor 0.29</span><span>pm-AMM CPI</span><span>Perps CPI</span><span>Permissionless keeper</span><span>Devnet</span>
            </div>
          </div>
        </section>


        <section className="section position-section" aria-label="Why ShotStack is infrastructure">
          <div className="section-head">
            <div>
              <span className="eyebrow">A PRIMITIVE, NOT ANOTHER TERMINAL</span>
              <h2>Everyone else wraps pm-AMM. We raised the floor under it.</h2>
            </div>
            <div className="section-side">Meta-layer · Open program</div>
          </div>
          <div className="position-table">
            <div className="position-row position-head">
              <span />
              <span>Typical pm-AMM frontend</span>
              <span className="position-us">ShotStack</span>
            </div>
            {[
              ['Capital', 'Split per position — $500 buys one bet', 'One deposit — $500 backstops ten conditional shots'],
              ['Execution', 'Manual, one market at a time', 'Epoch-locked: first trigger settles, the rest vanish'],
              ['Integration', 'Closed UI — click and hope', 'Open Anchor program; any keeper or vault can compose'],
              ['Settlement', 'Routed by the app', 'Atomic PDA-signed pm-AMM CPI in one instruction'],
            ].map((r) => (
              <div className="position-row" key={r[0]}>
                <span className="position-key">{r[0]}</span>
                <span className="position-them">{r[1]}</span>
                <span className="position-us">{r[2]}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="section markets-section" aria-label="Live pm-AMM markets">
          <div className="section-head">
            <div>
              <span className="eyebrow">LIVE MARKETS · pm-AMM</span>
              <h2>Six prediction markets. One primitive.</h2>
            </div>
            <div className="section-side">{MARKET_SEEDS.length} markets live on devnet</div>
          </div>
          <div className="markets-grid">
            {MARKET_SEEDS.map((m) => {
              const live = markets[m.key];
              return (
                <article className="market-card" key={m.key}>
                  <div className="market-top"><span className="market-key">{m.key}</span></div>
                  <b>{m.name}</b>
                  <div className="market-odds">
                    <span>YES</span>
                    <strong>{live ? `${Math.round(live.yesProbability)}%` : '—'}</strong>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <section className="section why-section" aria-label="Why pm-AMM">
          <div className="section-head">
            <div>
              <span className="eyebrow">WHY pm-AMM</span>
              <h2>Prediction liquidity a conditional dollar can reach.</h2>
            </div>
            <div className="section-side">PREDICT · Spark</div>
          </div>
          <div className="why-grid">
            <article><span className="why-num">01</span><b>Outcome-token AMM</b><p>pm-AMM prices YES/NO shares on a continuous curve, so a reservation can buy real prediction exposure the instant its trigger hits — no order book, no counterparty to find.</p></article>
            <article><span className="why-num">02</span><b>One deposit, many events</b><p>Because settlement is a single PDA-signed swap, one deposit can express ten independent event bets at once without splitting collateral.</p></article>
            <article><span className="why-num">03</span><b>Atomic by construction</b><p>The vault settles straight through the live PREDICT pm-AMM program, receives outcome tokens, and forwards them to the owner in the same instruction.</p></article>
          </div>
        </section>

        <section className="section proof-section" aria-label="Verified on-chain">
          <div className="section-head">
            <div>
              <span className="eyebrow">VERIFIED ON-CHAIN · DEVNET</span>
              <h2>Not a mock. Real transactions.</h2>
            </div>
            <a className="text-link" href={SOLSCAN.account(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">Program ↗</a>
          </div>
          <div className="proof-grid">
            {[
              { label: 'Create vault + $500 deposit', sig: '3jj7ohpN1PSQCZnC9NBvNGfpm5ZGPxbbVqcG2JfsdLjme7dZjqzEpho7KsPFMx1VicFrfSyx5ojfBFqxqMShkkEt' },
              { label: 'Arm 10 shots · one signature', sig: '5GYgghLb8UEEscuWLzEpYFoTWAkfFkT5fs5KXeW4CNLbvXUyewhxLLVAwXgh9VSyVvQYbGwYZRDANhuCKNRVz3XA' },
              { label: 'Settle prediction via pm-AMM', sig: '4EQf7jjhJ58MCB1kRPe9YsEVn3B946s6A2kutaagEx34BMvUeEU9hWzhJaYpRZrpUoYZWw59yQRDrHsik794SFJR' },
              { label: 'Reclaim 9 dead tickets', sig: 'FkjArqDav9jQ1yHB5TEX2Pb2BEaALt8f4W8VyvUh8rEZj528zJH6PKH3HRpXY9M6U1tUTt3r9EZyowW9nwpCiaT' },
            ].map((p) => (
              <a key={p.sig} className="proof-card" href={SOLSCAN.tx(p.sig)} target="_blank" rel="noreferrer">
                <span className="proof-label">{p.label}</span>
                <span className="proof-sig">{p.sig.slice(0, 10)}…{p.sig.slice(-6)}</span>
                <span className="proof-link">View ↗</span>
              </a>
            ))}
          </div>
        </section>
      </main>

      <footer>
        <div className="footer-brand"><span className="brand-mark small"><LogoMark size={18} /></span> ShotStack</div>
        <p>One deposit. Many conditional shots. Strict mutual exclusion on Solana.</p>
        <div className="footer-links">
          <a href={SOLSCAN.account(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">Vault program</a>
          <a href={SOLSCAN.account(PM_AMM_PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">pm-AMM</a>
          <a href="https://github.com/NSEVEjk0/shotstack" target="_blank" rel="noreferrer">GitHub</a>
        </div>
      </footer>

      {toast && <div className={`toast ${toast.tone}`}>{toast.text}</div>}
      {phase === 'loading' && <div className="boot-overlay"><div className="spinner" /><span>Spinning up a funded devnet wallet…</span></div>}
      {error && (
        <div className="error-banner">
          <strong>Demo funds are replenishing.</strong>
          <span>{error}</span>
          <button onClick={handleFaucet} disabled={!!busy}>Retry faucet</button>
        </div>
      )}
      {busy && balances && <div className="busy-pill"><span className="spinner small" />{busy}</div>}
    </div>
  );
}

function ShotCard({
  shot,
  selected,
  status,
  locked,
  amount,
  liveProbability,
  explorerUrl,
  onToggle,
  onSettle,
  busy,
}: {
  shot: ShotTemplate;
  selected: boolean;
  status: 'selected' | 'idle' | 'live' | 'won' | 'cancelled';
  locked: boolean;
  amount: number;
  liveProbability?: number;
  explorerUrl?: string;
  onToggle: () => void;
  onSettle: () => void;
  busy: boolean;
}) {
  const sideLabel = shot.kind === 'predict' ? (shot.side === 1 ? 'YES' : 'NO') : shot.side === 1 ? 'LONG' : 'LIMIT';
  const statusLabel = status === 'live' ? 'LIVE' : status === 'won' ? 'FILLED' : status === 'cancelled' ? 'AUTO-CANCELED' : selected ? 'READY' : 'OFF';
  return (
    <article className={`shot-card ${selected ? 'selected' : ''} ${status} ${shot.kind}`}>
      <button className="card-toggle" onClick={onToggle} disabled={locked} aria-label={`Toggle shot ${shot.id}`}>
        {selected ? '✓' : '+'}
      </button>
      <div className="shot-topline">
        <span className={`venue-pill ${shot.kind}`}>{shot.tag}</span>
        <span className={`status-pill ${status}`}>{statusLabel}</span>
      </div>
      <div className="shot-number">#{String(shot.id).padStart(2, '0')}</div>
      <h3>{shot.name}</h3>
      <p>{shot.subtitle}</p>
      <div className="shot-data">
        <div><span>Side</span><b className={shot.side === 1 ? 'yes' : 'no'}>{sideLabel}</b></div>
        <div><span>Trigger</span><b>{shot.triggerLabel}</b></div>
        <div><span>Reserved</span><b>{usd(amount)}</b></div>
      </div>
      {shot.kind === 'predict' && (
        <div className="probability-line">
          <span>Market now</span>
          <b>{liveProbability !== undefined ? `${liveProbability.toFixed(0)}% YES` : `${bps(shot.trigger)} trigger`}</b>
        </div>
      )}
      <div className="shot-footer">
        {status === 'live' ? (
          <button className="settle-button" onClick={onSettle} disabled={busy}>Simulate trigger · atomic settle →</button>
        ) : status === 'won' ? (
          <a href={explorerUrl ?? SOLSCAN.account(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer" className="shot-note good">Filled · view transaction ↗</a>
        ) : status === 'cancelled' ? (
          <span className="shot-note dead"><s>AUTO-CANCELED</s> · EPOCH BUMPED</span>
        ) : (
          <span className="shot-note">Armed together with one signature</span>
        )}
      </div>
    </article>
  );
}

function cleanError(e: any): string {
  const msg = String(e?.message || e || 'Transaction failed');
  if (msg.includes('User rejected')) return 'Transaction rejected';
  if (msg.includes('0x1774') || msg.includes('InvalidEpoch')) return 'That shot is stale — another shot already won the epoch.';
  if (msg.includes('0x1775') || msg.includes('TriggerNotMet')) return 'Trigger not met yet.';
  if (msg.includes('insufficient funds')) return 'Not enough mSOL for fees or mUSDC for the deposit.';
  if (msg.includes('Transaction too large')) return 'Transaction exceeded Solana packet size.';
  return msg.split('\n')[0].slice(0, 180);
}
