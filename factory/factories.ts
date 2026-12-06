// A project's factories (README.md, "Factories"): each a named line with its own ordered list of
// the engine's stations, and how many items it works at once. A project writes them in
// `.factory/factories.ts`:
//
//   import { defineFactories } from "<the engine>/factories.ts";
//   export default defineFactories([
//     { id: "fast", name: "Fast track", stations: ["contract", "build", "verify", "ci", "ci-fix", "merge"], parallel: 2,
//       takes: { label: "small" } },
//     { id: "main", name: "Main", stations: [...], parallel: 1 },
//   ]);
//   export const defaultFactory = "main";
//
// A new item goes to the first factory whose `takes` matches it (every part given must hold),
// else to the `defaultFactory` (main when it isn't named). A factory with no `takes` takes
// nothing by routing.
//
// Plain TypeScript that Node runs by stripping its types (no build step), and plain data, so a
// station or a factory may later come from another repository. The engine checks the list again
// when it loads it (factories.mjs), since a project's typecheck is not the engine's.

// The stations a factory may list: the engine's own, in their usual order.
export type StationId =
  | "contract"
  | "mockup"
  | "build"
  | "verify"
  | "design"
  | "walkthrough"
  | "ci"
  | "ci-fix"
  | "merge"
  | "deployable";

// An item's kind, as the engine stores it.
export type Kind = "bug" | "change" | "factory" | "step";

// A factory's routing rule: what is known of an item when it is added.
export type Takes = {
  label?: string; // the item's issue has this label
  kind?: Kind;
  screens?: boolean;
  source?: "issue" | "brief" | "step";
};

export type Factory = {
  id: string;
  name: string;
  stations: StationId[];
  parallel: number;
  takes?: Takes;
};

// The list as given: it is here so a project's typecheck catches a misspelled station.
export function defineFactories(list: Factory[]): Factory[] {
  return list;
}
