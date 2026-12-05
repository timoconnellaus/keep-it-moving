// A project's factories (README.md, "Factories"): each a named line with its own ordered list of
// the engine's stations, and how many items it works at once. A project writes them in
// `.factory/factories.ts`:
//
//   import { defineFactories } from "<the engine>/factories.ts";
//   export default defineFactories([
//     { id: "fast", name: "Fast track", stations: ["contract", "build", "verify", "ci", "ci-fix", "merge"], parallel: 2 },
//   ]);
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

export type Factory = {
  id: string;
  name: string;
  stations: StationId[];
  parallel: number;
};

// The list as given: it is here so a project's typecheck catches a misspelled station.
export function defineFactories(list: Factory[]): Factory[] {
  return list;
}
