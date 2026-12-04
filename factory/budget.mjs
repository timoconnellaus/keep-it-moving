// The per-item budget (README.md, "Budget"): what an item's sessions may cost, in list dollars,
// before the factory holds it for the coordinator. Pure; factory.mjs reads the cost and holds.
//
// The limit grows with each hold the coordinator resolved: an item held once may carry on to twice
// the budget, then three times, so resolving a hold is a deliberate "spend another budget's worth".

export const itemLimit = (item, budget) =>
  budget * ((item.budgetHolds ?? 0) + 1);

const dollars = (n) => `$${n.toFixed(2)}`;

// The over-budget event for an item that costs `cost`, or null while it is within its limit.
export function overBudget(item, cost, budget) {
  if (cost == null || !budget) return null;
  const limit = itemLimit(item, budget);
  if (cost <= limit) return null;
  return {
    type: "over-budget",
    reason: `over budget: ${dollars(cost)} of ${dollars(limit)}`,
    detail: `The item's sessions have cost ${dollars(cost)} at list prices, over its limit of ${dollars(limit)} (budget.item ${dollars(budget)}${item.budgetHolds ? ` × ${item.budgetHolds + 1}` : ""}). Look at why (its retro reads the transcripts), then drop it, split it, or resolve it with --detail to allow another ${dollars(budget)}.`,
  };
}
