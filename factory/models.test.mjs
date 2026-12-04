// Model by the work (models.mjs; README.md, "Models"): the contract's tag picks each station's
// model from the project's table, size only raises, the builder's advisor ranks above it, and an
// item's own --builder wins.

import assert from "node:assert/strict";
import { test } from "node:test";
import { builderFor, pick, workLine, workProblem } from "./models.mjs";
import { validate } from "./project.mjs";

const config = (models) =>
  validate({ name: "x", repo: "me/x", models }, { root: "/tmp/x-repo" });

const TABLE = {
  roles: { builder: "opus", verifier: "opus" },
  byWork: {
    screens: { designer: "fable", design: "fable", builder: "opus" },
    risky: { builder: "opus" },
    routine: { builder: "sonnet", advisor: "opus" },
    docs: { builder: "sonnet" },
  },
  bySize: { large: { builder: "opus" } },
};

test("the contract's tag is a kind and a size, each from its list", () => {
  assert.equal(workProblem({ kind: "routine", size: "normal" }), null);
  assert.match(
    workProblem({ size: "normal" }),
    /--kind is one of screens, risky, routine, docs/,
  );
  assert.match(
    workProblem({ kind: "routine", size: "huge" }),
    /--size is one of small, normal, large/,
  );
});

test("routine work: a Sonnet builder with Opus advice; risky and screens keep Opus; docs Sonnet alone", () => {
  const m = config(TABLE).models;
  assert.deepEqual(builderFor(m, { kind: "routine", size: "normal" }), {
    builder: "sonnet",
    advisor: "opus",
  });
  assert.deepEqual(builderFor(m, { kind: "risky", size: "small" }), {
    builder: "opus",
    advisor: null,
  });
  assert.deepEqual(builderFor(m, { kind: "docs", size: "small" }), {
    builder: "sonnet",
    advisor: null,
  });
  assert.equal(
    pick(m, { kind: "screens", size: "normal" }, "designer", "x"),
    "fable",
  );
  // A station the row doesn't name runs on its default.
  assert.equal(
    pick(m, { kind: "routine", size: "normal" }, "verifier", "opus"),
    "opus",
  );
  // No tag: the defaults.
  assert.deepEqual(builderFor(m, null), { builder: "opus", advisor: null });
});

test("size only raises: large routine gets an Opus builder, and the advice drops (it doesn't rank above)", () => {
  const m = config(TABLE).models;
  assert.deepEqual(builderFor(m, { kind: "routine", size: "large" }), {
    builder: "opus",
    advisor: null,
  });
  const lower = config({
    byWork: { screens: { builder: "fable" } },
    bySize: { large: { builder: "sonnet" } },
  }).models;
  assert.equal(
    builderFor(lower, { kind: "screens", size: "large" }).builder,
    "fable",
  );
});

test("an item's own --builder wins over the table; its advice stays only when it ranks above", () => {
  const m = config(TABLE).models;
  assert.deepEqual(
    builderFor(m, { kind: "routine", size: "normal" }, "fable"),
    {
      builder: "fable",
      advisor: null,
    },
  );
  assert.deepEqual(
    builderFor(m, { kind: "routine", size: "normal" }, "haiku"),
    {
      builder: "haiku",
      advisor: "opus",
    },
  );
});

test("the plain line for status and kim", () => {
  assert.equal(
    workLine({
      work: { kind: "routine", size: "normal" },
      builderModel: "sonnet",
      advisorModel: "opus",
    }),
    "routine, normal: builder Sonnet with Opus advice",
  );
  assert.equal(
    workLine({
      work: { kind: "risky", size: "large" },
      builderModel: "opus",
      advisorModel: null,
    }),
    "risky, large: builder Opus",
  );
  assert.equal(workLine({ builderModel: "opus" }), null);
});

test("the config's tables are checked: kinds, sizes, stations and models", () => {
  assert.deepEqual(config({}).models.byWork, {});
  assert.throws(
    () =>
      config({
        byWork: {
          chores: { builder: "sonnet" },
          routine: { contract: "sonnet", builder: "gpt", advisor: null },
        },
        bySize: { huge: {} },
      }),
    (err) => {
      assert.match(
        err.message,
        /models\.byWork\.chores is not one of screens, risky, routine, docs/,
      );
      assert.match(
        err.message,
        /models\.byWork\.routine\.contract is not a station/,
      );
      assert.match(err.message, /models\.byWork\.routine\.builder names gpt/);
      assert.match(
        err.message,
        /models\.bySize\.huge is not one of small, normal, large/,
      );
      assert.doesNotMatch(err.message, /routine\.advisor/);
      return true;
    },
  );
});

test("ci.fixRounds: 2 unless the config says otherwise, a whole number", () => {
  assert.equal(config({}).ci.fixRounds, 2);
  assert.equal(
    validate(
      { name: "x", repo: "me/x", ci: { fixRounds: 3 } },
      { root: "/tmp/x-repo" },
    ).ci.fixRounds,
    3,
  );
  assert.throws(
    () =>
      validate(
        { name: "x", repo: "me/x", ci: { fixRounds: 1.5 } },
        { root: "/tmp/x-repo" },
      ),
    /ci\.fixRounds must be a whole number/,
  );
});

test("a kind's row per size: only small routine work builds on Sonnet (owner, 2026-12-04)", () => {
  const m = config({
    roles: { builder: "opus", verifier: "opus" },
    byWork: {
      routine: {
        builder: "opus",
        small: { builder: "sonnet", advisor: "opus" },
      },
      docs: { builder: "sonnet" },
    },
    bySize: { large: { builder: "opus" } },
  }).models;
  assert.deepEqual(builderFor(m, { kind: "routine", size: "small" }), {
    builder: "sonnet",
    advisor: "opus",
  });
  assert.deepEqual(builderFor(m, { kind: "routine", size: "normal" }), {
    builder: "opus",
    advisor: null,
  });
  assert.deepEqual(builderFor(m, { kind: "docs", size: "normal" }), {
    builder: "sonnet",
    advisor: null,
  });
  assert.deepEqual(builderFor(m, { kind: "docs", size: "large" }), {
    builder: "opus",
    advisor: null,
  });
});

test("a size row inside a kind is checked like any row", () => {
  assert.throws(
    () => config({ byWork: { routine: { small: { contract: "sonnet" } } } }),
    /models\.byWork\.routine\.small\.contract is not a station/,
  );
});
