export type ShotKind = 'predict' | 'perp';

export type ShotTemplate = {
  id: number;
  kind: ShotKind;
  marketKey?: string;
  name: string;
  subtitle: string;
  side: 0 | 1;
  trigger: number;
  triggerLabel: string;
  tag: string;
};

export const SHOTS: ShotTemplate[] = [
  {
    id: 1,
    kind: 'predict',
    marketKey: 'sol300',
    name: 'SOL closes above $300',
    subtitle: 'Buy YES if the crowd crosses 55%',
    side: 1,
    trigger: 5500,
    triggerLabel: 'YES ≥ 55%',
    tag: 'Predict',
  },
  {
    id: 2,
    kind: 'predict',
    marketKey: 'btc150k',
    name: 'BTC trades above $150k',
    subtitle: 'Buy YES if the crowd crosses 45%',
    side: 1,
    trigger: 4500,
    triggerLabel: 'YES ≥ 45%',
    tag: 'Predict',
  },
  {
    id: 3,
    kind: 'predict',
    marketKey: 'fedcut',
    name: 'Fed cuts rates in December',
    subtitle: 'Fade YES if the crowd crosses 70%',
    side: 0,
    trigger: 7000,
    triggerLabel: 'YES ≥ 70%',
    tag: 'Predict',
  },
  {
    id: 4,
    kind: 'predict',
    marketKey: 'eth5k',
    name: 'ETH closes above $5k',
    subtitle: 'Buy YES if the crowd crosses 35%',
    side: 1,
    trigger: 3500,
    triggerLabel: 'YES ≥ 35%',
    tag: 'Predict',
  },
  {
    id: 5,
    kind: 'predict',
    marketKey: 'sol_etf',
    name: 'Spot SOL ETF approved by Q1',
    subtitle: 'Fade YES if the crowd crosses 80%',
    side: 0,
    trigger: 8000,
    triggerLabel: 'YES ≥ 80%',
    tag: 'Predict',
  },
  {
    id: 6,
    kind: 'predict',
    marketKey: 'sol_eth',
    name: 'SOL/ETH ratio above 0.08',
    subtitle: 'Buy YES if the crowd crosses 50%',
    side: 1,
    trigger: 5000,
    triggerLabel: 'YES ≥ 50%',
    tag: 'Predict',
  },
  {
    id: 7,
    kind: 'perp',
    name: 'SOL dip limit',
    subtitle: 'Release collateral for a SOL long at $120',
    side: 0,
    trigger: 120,
    triggerLabel: 'Target $120',
    tag: 'Perp',
  },
  {
    id: 8,
    kind: 'perp',
    name: 'BTC dip limit',
    subtitle: 'Release collateral for a BTC long at $95k',
    side: 0,
    trigger: 95000,
    triggerLabel: 'Target $95k',
    tag: 'Perp',
  },
  {
    id: 9,
    kind: 'perp',
    name: 'ETH breakout',
    subtitle: 'Release collateral above $4k',
    side: 1,
    trigger: 4000,
    triggerLabel: 'Target $4k',
    tag: 'Perp',
  },
  {
    id: 10,
    kind: 'perp',
    name: 'SOL breakout',
    subtitle: 'Release collateral above $250',
    side: 1,
    trigger: 250,
    triggerLabel: 'Target $250',
    tag: 'Perp',
  },
];

export function shotById(id: number): ShotTemplate {
  const shot = SHOTS.find((s) => s.id === id);
  if (!shot) throw new Error(`Unknown shot ${id}`);
  return shot;
}
