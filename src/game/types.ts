export type WeaponKind = 'bat' | 'chain' | 'fist';

export interface RaceStats {
  place: number;
  timeSec: number;
  kos: number;
  nearMisses: number;
  maxSpeed: number;
  score: number;
  finished: boolean;
  maxCombo: number;
}
