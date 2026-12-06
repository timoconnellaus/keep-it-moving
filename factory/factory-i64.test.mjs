// Factory item i64 (issue #64), example 7 and the quick fixes from #16: a decision's options name
// the station and what happens, and say "comment", never "note".
//
//   7. Given i70 held at contract, when its sheet opens, then the retry option reads "Run the
//      contract again", with the detail "A fresh contract session starts with your comment in its
//      prompt". At verify it reads "Run the verifier again", and send-back reads "Send it back to
//      the builder with your comment".
//
// The sheet shows the options the engine puts on the item's decision gate (gates.mjs,
// decisionGate), so this checks them there, for a product hold (the only kind the owner decides).

import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionGate } from "./gates.mjs";
import { decisionOptions } from "./machine.mjs";

const NOW = "2026-12-06T10:00:00.000Z";

const held = (station, reason) => ({
  id: "i70",
  title: "Invoices show the client's address",
  kind: "change",
  station,
  waiting: {
    reason,
    since: NOW,
    class: "product",
    repeat: false,
    prevent: "Agree which address an invoice shows before building it",
    issues: [],
  },
  history: [
    { type: "start", at: NOW, station },
    {
      type: "blocked",
      at: NOW,
      station,
      detail:
        "The examples say the billing address, the design says the site address.",
    },
  ],
});

const optionsAt = (station) => {
  const item = held(
    station,
    "blocked: the examples and the design disagree on the address",
  );
  const gate = decisionGate(item, { now: NOW });
  assert.ok(gate, `a product hold at ${station} opens a decision gate`);
  assert.deepEqual(
    gate.decision.options.map((o) => o.id),
    decisionOptions(item).map((o) => o.id),
  );
  return gate.decision.options;
};

const text = (option) => `${option.label} ${option.detail ?? ""}`;

test("7. held at contract: the retry option reads “Run the contract again”, with what happens", () => {
  const options = optionsAt("contract");
  const retry = options.find((o) => o.id === "retry");
  assert.ok(retry, "a first product hold at contract offers a retry");
  assert.equal(retry.label, "Run the contract again");
  assert.match(
    retry.detail ?? "",
    /^A fresh contract session starts with your comment in its prompt\.?$/,
  );
});

test("7. held at verify: the retry option reads “Run the verifier again”", () => {
  const options = optionsAt("verify");
  const retry = options.find((o) => o.id === "retry");
  assert.ok(retry, "a first product hold at verify offers a retry");
  assert.equal(retry.label, "Run the verifier again");
  assert.match(retry.detail ?? "", /comment/i);
});

test("7. held at verify: send-back reads “Send it back to the builder with your comment”", () => {
  const options = optionsAt("verify");
  const back = options.find((o) => o.id === "send-back");
  assert.ok(back, "a hold at verify can send the build back");
  assert.match(
    text(back),
    /^Send it back to the builder,? with your comment/i,
    `send-back reads: ${text(back)}`,
  );
});

test("“note” becomes “comment”: no option at contract, verify or design says note, and those that take one say comment", () => {
  for (const station of ["contract", "verify", "design"]) {
    const options = optionsAt(station);
    for (const option of options)
      assert.doesNotMatch(
        text(option),
        /\bnotes?\b/i,
        `${station}, ${option.id}: ${text(option)}`,
      );
    for (const id of ["retry", "send-back"]) {
      const option = options.find((o) => o.id === id);
      if (option)
        assert.match(text(option), /\bcomment\b/i, `${station}, ${id}`);
    }
  }
});

test("the options name what happens: the retry at contract and at verify differ, each naming its station", () => {
  const contract = optionsAt("contract").find((o) => o.id === "retry");
  const verify = optionsAt("verify").find((o) => o.id === "retry");
  assert.notEqual(contract.label, verify.label);
  assert.match(contract.label, /contract/i);
  assert.match(verify.label, /verifier/i);
});
