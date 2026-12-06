import rawMarkets from '../markets.json';

export type MarketSeed = {
  key: string;
  name: string;
  initialPriceBps: number;
  yesProbability: number;
  depositUsdc: number;
  marketId: string;
  market: string;
  yesMint: string;
  noMint: string;
  marketVault: string;
  authority: string;
  createdAt: string;
  signature: string;
};

export const MARKET_SEEDS = rawMarkets as MarketSeed[];

export function marketByKey(key: string): MarketSeed {
  const market = MARKET_SEEDS.find((m) => m.key === key);
  if (!market) throw new Error(`Unknown market: ${key}`);
  return market;
}
