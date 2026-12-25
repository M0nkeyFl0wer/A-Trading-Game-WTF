/** How a profit or loss is written and coloured, shared by the P&L table and the debrief. */
const balanceFmt = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
});

export const pnlFmt = (value: number) => {
  const prefix = value >= 0 ? '+' : '';
  return `${prefix}${balanceFmt.format(value)}`;
};

export const pnlClass = (value: number) => {
  if (value > 0) return 'pnl-positive';
  if (value < 0) return 'pnl-negative';
  return 'pnl-zero';
};
