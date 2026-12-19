import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("init registers a localized Earnable Skill feature type without changing existing types", async () => {
  const hooks = new Map();
  globalThis.Hooks = { once: (name, callback) => hooks.set(name, callback), on: () => {} };
  globalThis.foundry = {
    applications: {
      api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (base) => base }
    }
  };
  globalThis.game = { settings: { register: () => {}, registerMenu: () => {} } };
  const existingType = { label: "DND5E.Feature.Class.Label" };
  globalThis.CONFIG = { DND5E: { featureTypes: { class: existingType } } };

  await import("../scripts/main.js");
  hooks.get("init")();

  const types = CONFIG.DND5E.featureTypes;
  assert.equal(types.class, existingType);
  assert.deepEqual(types.threeHousesRanksEarnableSkill, {
    label: "THR.FeatureType.EarnableSkill"
  });
  const translations = JSON.parse(await readFile(new URL("../lang/en.json", import.meta.url)));
  assert.equal(translations.THR.FeatureType.EarnableSkill, "Earnable Skill");
});
