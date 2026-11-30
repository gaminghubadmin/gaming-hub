export interface AssetEntry {
  key: string;
  path: string;
}

/**
 * Snake & Ladder renders the board, snakes, ladders, dice, and tokens
 * procedurally via Phaser Graphics, and synthesizes SFX via Web Audio in
 * AudioManager — so no blocking external media preloads are required.
 */
export const AssetManifest = {
  images: [] as AssetEntry[],
  dice: [] as AssetEntry[],
  audio: [] as AssetEntry[],
};
