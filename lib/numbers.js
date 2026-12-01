// Each number has its own neon colour, used on the wheel, grid and balls.
export const NUMBER_COLORS = [
  '#ff4d6d', // 0 neon red
  '#ff8a3d', // 1 neon orange
  '#ffd23f', // 2 gold
  '#b6ff3b', // 3 lime
  '#22f59a', // 4 neon green
  '#2ee6e6', // 5 cyan
  '#3fa9ff', // 6 electric blue
  '#7b6cff', // 7 indigo
  '#c06bff', // 8 neon purple
  '#ff4fd8', // 9 magenta
];

export const numberVars = (n) => ({ '--c': NUMBER_COLORS[n] ?? '#888' });
