import test from "node:test";
import assert from "node:assert/strict";

globalThis.foundry = {
  applications: {
    api: {
      ApplicationV2: class { _onRender() {} },
      HandlebarsApplicationMixin: (base) => base,
      DialogV2: { wait: async () => selected.shift() }
    },
    ux: { TextEditor: { implementation: { getDragEventData: (event) => {
      try {
        return JSON.parse(event.dataTransfer.getData("text/plain"));
      } catch {
        return {};
      }
    } } } },
    handlebars: { renderTemplate: async (_template, context) => {
      prompts.push(context);
      return "";
    } }
  }
};

let rewards;
let selected;
let prompts;
let sources;
let errors;
let warnings;
let notifications;
globalThis.game = {
  user: {},
  settings: { get: (_module, key) => key === "rankRewards" ? rewards : 12 },
  i18n: { localize: (key) => key, format: (key, data) => `${key} ${JSON.stringify(data)}` }
};
globalThis.ui = { notifications: {
  error: (message) => errors.push(message),
  warn: (message) => warnings.push(message),
  info: (message) => notifications.push(message)
} };
globalThis.Hooks = { callAll: () => {} };
globalThis.fromUuid = async (uuid) => sources.get(uuid);

const { claimRewards } = await import("../scripts/rewards.js");
const { commitAllocation, editTalentField, promoteTalent, getTotalXP, setPool } = await import("../scripts/actor-data.js");
const { RewardSettings } = await import("../scripts/reward-settings.js");
const { registerSheetTab } = await import("../scripts/sheet-tab.js");
const MODULE = "three-houses-ranks";

function reset() {
  rewards = {};
  selected = [];
  prompts = [];
  sources = new Map();
  errors = [];
  warnings = [];
  notifications = [];
}

function source(uuid, type = "feat") {
  const item = {
    uuid, type, name: uuid, img: `icons/${uuid}.webp`, documentName: "Item",
    testUserPermission: () => true,
    toObject: () => ({ _id: "original", name: uuid, type, flags: {} })
  };
  sources.set(uuid, item);
  return item;
}

function rewardSlot(input) {
  const image = {};
  const name = {};
  const slot = {
    image,
    name,
    querySelector: (selector) => ({
      "[data-reward-input]": input,
      "[data-reward-image]": image,
      "[data-reward-name]": name
    })[selector]
  };
  input.closest = () => slot;
  return slot;
}

function actor(rank = "E") {
  const flags = { talents: { swords: { rank } } };
  return {
    name: "Test", type: "character", isOwner: true, items: [],
    getFlag: (_module, path) => path.split(".").reduce((v, key) => v?.[key], flags),
    async setFlag(_module, path, value) {
      const keys = path.split(".");
      let target = flags;
      for (const key of keys.slice(0, -1)) target = target[key] ??= {};
      target[keys.at(-1)] = value;
    },
    async unsetFlag(_module, path) {
      const keys = path.split(".");
      const parent = this.getFlag(MODULE, keys.slice(0, -1).join("."));
      if (parent) delete parent[keys.at(-1)];
    },
    async update(updates) {
      for (const [path, value] of Object.entries(updates)) {
        const keys = path.replace(`flags.${MODULE}.`, "").split(".");
        const last = keys.at(-1);
        if (last.startsWith("-=")) {
          const parent = this.getFlag(MODULE, keys.slice(0, -1).join("."));
          if (parent) delete parent[last.slice(2)];
        } else {
          await this.setFlag(MODULE, keys.join("."), value);
        }
      }
    },
    async createEmbeddedDocuments(type, documents) {
      assert.equal(type, "Item");
      const created = documents.map((data) => ({
        data,
        getFlag: (_module, key) => data.flags[MODULE]?.[key]
      }));
      this.items.push(...created);
      return created;
    }
  };
}

test("empty rows do nothing and starting E rewards are granted once", async () => {
  reset();
  const character = actor();
  await claimRewards(character);
  assert.equal(character.items.length, 0);
  assert.deepEqual(errors, []);

  source("Item.start");
  rewards = { swords: { r0: ["Item.start"] } };
  await claimRewards(character);
  await claimRewards(character);
  assert.equal(character.items.length, 1);
  assert.equal(character.items[0].data._id, undefined);
  assert.equal(character.getFlag(MODULE, "rewardClaims.swords.r0"), "Item.start");
});

test("total talent XP includes the pool and lifetime investment without double-counting progress", async () => {
  reset();
  const character = actor();
  await setPool(character, 10);
  assert.equal(getTotalXP(character), 10);
  await commitAllocation(character, "swords", 1);
  assert.equal(getTotalXP(character), 10);
  await promoteTalent(character, "swords");
  assert.equal(getTotalXP(character), 10);
  await commitAllocation(character, "faith", 1);
  assert.equal(getTotalXP(character), 10);
  await editTalentField(character, "swords", "rank", "B");
  assert.equal(getTotalXP(character), 10);
  await setPool(character, 3);
  assert.equal(getTotalXP(character), 5);
});

test("manual reconciliation restores deleted rewards at eligible ranks without duplicates", async () => {
  reset();
  source("Item.heal", "spell");
  source("Item.nosferatu", "spell");
  rewards = { faith: { r1: ["Item.heal"], r3: ["Item.nosferatu"] } };
  const character = actor();
  await editTalentField(character, "faith", "rank", "D+");
  character.items.length = 0;
  await claimRewards(character);
  assert.equal(character.items.length, 0);
  await claimRewards(character, { reconcile: true });
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.heal", "Item.nosferatu"]);
  await claimRewards(character, { reconcile: true });
  assert.equal(character.items.length, 2);
});

test("manual reconciliation updates a prior selection to its current expanded bundle", async () => {
  reset();
  source("Item.heal", "spell");
  source("Item.nosferatu", "spell");
  source("Item.other", "spell");
  rewards = { faith: { r3: ["Item.heal"] } };
  const character = actor();
  await editTalentField(character, "faith", "rank", "D+");
  rewards.faith.r3 = ["Item.heal", "Item.nosferatu"];
  await claimRewards(character, { reconcile: true });
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.heal", "Item.nosferatu"]);
  assert.equal(prompts.length, 0);
  assert.deepEqual(character.getFlag(MODULE, "rewardClaims.faith.r3"), {
    uuids: ["Item.heal", "Item.nosferatu"]
  });
});

test("manual reconciliation asks for a new selection if old choice is no longer configured", async () => {
  reset();
  source("Item.old");
  source("Item.new");
  source("Item.other");
  rewards = { swords: { r1: ["Item.old"] } };
  const character = actor();
  await editTalentField(character, "swords", "rank", "E+");
  rewards.swords.r1 = [{ choice: ["Item.new", "Item.other"] }];
  selected.push("Item.other");
  await claimRewards(character, { reconcile: true });
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.old", "Item.other"]);
  assert.equal(prompts.length, 1);
  assert.equal(character.getFlag(MODULE, "rewardClaims.swords.r1"), "Item.other");
});

test("manual reconciliation recognizes existing source-linked items without matching by name", async () => {
  reset();
  source("Item.heal", "spell");
  source("Compendium.world.spells.Item.nosferatu", "spell");
  rewards = { faith: { r3: [["Item.heal", "Compendium.world.spells.Item.nosferatu"]] } };
  const character = actor();
  await character.setFlag(MODULE, "talents.faith", { rank: "D+" });
  character.items.push({
    _stats: { duplicateSource: "Item.heal" },
    getFlag: () => undefined
  });
  character.items.push({
    _stats: { compendiumSource: "Compendium.world.spells.Item.nosferatu" },
    getFlag: () => undefined
  });
  await claimRewards(character, { reconcile: true });
  assert.equal(character.items.length, 2);
  assert.deepEqual(character.getFlag(MODULE, "rewardClaims.faith.r3").uuids,
    ["Item.heal", "Compendium.world.spells.Item.nosferatu"]);
});

test("manual reconciliation recognizes an owned choice without prompting", async () => {
  reset();
  source("Item.heal", "spell");
  source("Item.other", "spell");
  rewards = { faith: { r3: [{ choice: ["Item.heal", "Item.other"] }] } };
  const character = actor();
  await character.setFlag(MODULE, "talents.faith", { rank: "D+" });
  character.items.push({ _stats: { duplicateSource: "Item.heal" }, getFlag: () => undefined });
  await claimRewards(character, { reconcile: true });
  assert.equal(character.items.length, 1);
  assert.equal(prompts.length, 0);
  assert.equal(character.getFlag(MODULE, "rewardClaims.faith.r3"), "Item.heal");
});

test("deferring a reward choice does not prevent later ranks from being reconciled", async () => {
  reset();
  for (const uuid of ["Item.a", "Item.b", "Item.later"]) source(uuid);
  rewards = { faith: { r1: [{ choice: ["Item.a", "Item.b"] }], r3: ["Item.later"] } };
  const character = actor();
  await character.setFlag(MODULE, "talents.faith", { rank: "D+" });
  selected.push(null);
  await claimRewards(character, { reconcile: true });
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.later"]);
  assert.equal(character.getFlag(MODULE, "rewardClaims.faith.r1"), undefined);
});

test("manual reconciliation is queued behind an in-progress automatic reward check", async () => {
  reset();
  source("Item.heal");
  rewards = { swords: { r1: ["Item.heal"] } };
  const character = actor("E+");
  await character.setFlag(MODULE, "rewardClaims.swords.r1", "Item.heal");
  const automatic = claimRewards(character);
  const manual = claimRewards(character, { reconcile: true });
  await Promise.all([automatic, manual]);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.heal"]);
});

test("manual reconciliation leaves higher-rank rewards alone and keeps a relinked pick", async () => {
  reset();
  for (const uuid of ["Item.a", "Item.b", "Item.c", "Item.high"]) source(uuid);
  rewards = { swords: { r1: ["Item.a", "Item.b"], r3: ["Item.high"] } };
  const character = actor();
  await editTalentField(character, "swords", "rank", "E+");
  rewards.swords.r1 = [{ choice: ["Item.a", "Item.c"] }, "Item.b"];
  await claimRewards(character, { reconcile: true });
  assert.equal(prompts.length, 0);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.a", "Item.b"]);
});

test("the sheet shows total XP and its claim button reconciles missing rewards", async () => {
  reset();
  source("Item.heal", "spell");
  rewards = { faith: { r3: ["Item.heal"] } };
  const character = actor();
  await character.setFlag(MODULE, "talents.faith", { rank: "D+", invested: 7 });
  await character.setFlag(MODULE, "pool", 3);
  await character.setFlag(MODULE, "rewardClaims.faith.r3", "Item.heal");

  const callbacks = {};
  const oldOn = Hooks.on;
  const oldDnd5e = globalThis.dnd5e;
  Hooks.on = (name, callback) => { callbacks[name] = callback; };
  class Sheet {
    static TABS = [];
    static PARTS = {};
    async _preparePartContext() { return {}; }
  }
  globalThis.dnd5e = { applications: { actor: { CharacterActorSheet: Sheet } } };
  try {
    registerSheetTab();
    const sheet = new Sheet();
    sheet.actor = character;
    sheet.isEditable = true;
    const context = await sheet._preparePartContext("three-houses-talents", {}, {});
    assert.equal(context.thr.totalXP, 10);

    const listeners = {};
    const root = { dataset: {}, addEventListener: (name, callback) => { listeners[name] = callback; } };
    callbacks.renderActorSheetV2(sheet, { querySelector: () => root });
    await claimRewards(character);
    assert.equal(character.items.length, 0);

    let granted;
    const created = new Promise((resolve) => { granted = resolve; });
    const create = character.createEmbeddedDocuments;
    character.createEmbeddedDocuments = async function (...args) {
      const result = await create.apply(this, args);
      granted();
      return result;
    };
    listeners.click({ target: { closest: () => ({
      dataset: { thrAction: "claim-rewards" }, closest: () => null
    }) } });
    await Promise.race([
      created,
      new Promise((_, reject) => setTimeout(() => reject(new Error("claim button did not grant reward")), 1000))
    ]);
    await claimRewards(character);
    assert.equal(character.items.length, 1);
    assert.equal(character.items[0].data.name, "Item.heal");
  } finally {
    Hooks.on = oldOn;
    globalThis.dnd5e = oldDnd5e;
  }
});

test("S+ reward settings and promotion work for existing S-rank actors", async () => {
  reset();
  source("Item.mastery");
  rewards = { swords: { r11: ["Item.mastery"] } };
  const row = (await new RewardSettings()._prepareContext()).talents[0].ranks.at(-1);
  assert.equal(row.id, "S+");
  assert.equal(row.choices[0].value, "Item.mastery");
  assert.equal(row.img, `modules/${MODULE}/assets/ranks/s-plus.png`);
  let saved;
  game.settings.set = async (_module, _key, value) => { saved = value; };
  await RewardSettings.save.call({
    element: { querySelectorAll: () => [
      { value: "Item.mastery", dataset: { talent: "swords", rank: "r11" } }
    ] },
    close: async () => {}
  });
  assert.deepEqual(saved.swords.r11, ["Item.mastery"]);

  const character = actor("S");
  await character.setFlag(MODULE, "talents.swords", { rank: "S", cost: null, trait: "none", invested: 100 });
  await character.setFlag(MODULE, "pool", 20);
  assert.equal(await commitAllocation(character, "swords", 20), true);
  assert.equal(await promoteTalent(character, "swords"), true);
  assert.equal(character.getFlag(MODULE, "talents.swords").rank, "S+");
  assert.equal(character.getFlag(MODULE, "talents.swords").cost, null);
  assert.equal(character.getFlag(MODULE, "rewardClaims.swords.r11"), "Item.mastery");
  assert.equal(character.items[0].data.name, "Item.mastery");
});

test("character creation grants single E rewards but defers choices until the sheet is opened", async () => {
  reset();
  const character = actor();
  source("Item.sword");
  source("Item.fire");
  source("Item.wind");
  rewards = { swords: { r0: ["Item.sword"] }, reason: { r0: [{ choice: ["Item.fire", "Item.wind"] }] } };
  await claimRewards(character, { startingOnly: true });
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.sword"]);
  assert.equal(prompts.length, 0);
  selected.push("Item.wind");
  await claimRewards(character);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.sword", "Item.wind"]);
});

test("opening a sheet during starting rewards processes deferred choices afterwards", async () => {
  reset();
  const character = actor();
  source("Item.sword");
  source("Item.fire");
  source("Item.wind");
  rewards = { swords: { r0: ["Item.sword"] }, reason: { r0: [{ choice: ["Item.fire", "Item.wind"] }] } };
  selected.push("Item.fire");
  const starting = claimRewards(character, { startingOnly: true });
  const opened = claimRewards(character);
  await Promise.all([starting, opened]);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.sword", "Item.fire"]);
});

test("rank jumps regrant deleted rewards, but retain rewards that still exist", async () => {
  reset();
  const character = actor();
  source("Item.eplus");
  source("Item.spell", "spell");
  source("Item.weapon", "weapon");
  rewards = { swords: { r1: ["Item.eplus"], r3: [{ choice: ["Item.spell", "Item.weapon"] }] } };
  selected.push("Item.weapon");

  await editTalentField(character, "swords", "rank", "D+");
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.eplus", "Item.weapon"]);
  assert.equal(prompts.length, 1);
  assert.deepEqual(prompts[0].items.map((item) => item.type), ["spell", "weapon"]);

  character.items.splice(1, 1);
  await editTalentField(character, "swords", "rank", "E");
  assert.equal(character.items.length, 1);
  selected.push("Item.spell");
  await editTalentField(character, "swords", "rank", "D+");
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.eplus", "Item.spell"]);
  assert.equal(prompts.length, 2);
  assert.equal(character.getFlag(MODULE, "rewardClaims.swords.r3"), "Item.spell");
});

test("a deleted reward is regranted on promotion after demotion", async () => {
  reset();
  const character = actor();
  source("Item.reward");
  rewards = { swords: { r1: ["Item.reward"] } };
  await character.setFlag(MODULE, "talents.swords", { rank: "E", allocated: 1, cost: 1 });
  await promoteTalent(character, "swords");
  assert.equal(character.items.length, 1);
  await editTalentField(character, "swords", "rank", "E");
  character.items.length = 0;
  await character.setFlag(MODULE, "talents.swords", { rank: "E", allocated: 1, cost: 1 });
  await promoteTalent(character, "swords");
  assert.equal(character.items.length, 1);
  assert.equal(character.items[0].data.name, "Item.reward");
  await claimRewards(character);
  assert.equal(character.items.length, 1);
});

test("deleting an item without recrossing its rank does not regrant it", async () => {
  reset();
  const character = actor();
  source("Item.reward");
  rewards = { swords: { r1: ["Item.reward"] } };
  await editTalentField(character, "swords", "rank", "E+");
  character.items.length = 0;
  await claimRewards(character);
  await editTalentField(character, "swords", "rank", "D");
  assert.equal(character.items.length, 0);
});

test("promotion grants rewards and a deferred choice can be claimed later", async () => {
  reset();
  const character = actor();
  await character.setFlag(MODULE, "talents.swords", { rank: "E", allocated: 1, cost: 1 });
  source("Item.first");
  source("Item.second");
  rewards = { swords: { r1: [{ choice: ["Item.first", "Item.second"] }] } };
  selected.push(null);
  assert.equal(await promoteTalent(character, "swords"), true);
  assert.equal(character.items.length, 0);
  selected.push("Item.second");
  await claimRewards(character);
  assert.equal(character.items[0].data.name, "Item.second");
});

test("missing sources do not grant an arbitrary choice and remain retryable", async () => {
  reset();
  const character = actor("E+");
  source("Item.first");
  rewards = { swords: { r1: [{ choice: ["Item.first", "Item.missing"] }] } };
  await claimRewards(character);
  assert.equal(character.items.length, 0);
  assert.equal(prompts.length, 0);
  assert.equal(errors.length, 1);
  source("Item.missing", "spell");
  selected.push("Item.missing");
  await claimRewards(character);
  assert.equal(character.items[0].data.type, "spell");
});

test("an item created before a claim-write failure is recovered without duplication", async () => {
  reset();
  const character = actor("E+");
  source("Item.first");
  rewards = { swords: { r1: ["Item.first"] } };
  const setFlag = character.setFlag;
  let fail = true;
  character.setFlag = async function (...args) {
    if (fail && args[1].startsWith("rewardClaims.")) {
      fail = false;
      throw new Error("write failed");
    }
    return setFlag.apply(this, args);
  };
  await claimRewards(character);
  assert.equal(errors.length, 1);
  await claimRewards(character);
  assert.equal(character.items.length, 1);
  assert.equal(character.getFlag(MODULE, "rewardClaims.swords.r1"), "Item.first");
});

test("inaccessible items remain unclaimed", async () => {
  reset();
  const character = actor("E+");
  source("Item.private").testUserPermission = () => false;
  rewards = { swords: { r1: ["Item.private"] } };
  await claimRewards(character);
  assert.equal(character.items.length, 0);
  assert.equal(character.getFlag(MODULE, "rewardClaims.swords.r1"), undefined);
  assert.equal(errors.length, 1);
});

test("a rank lowered while a choice is open cannot grant that reward", async () => {
  reset();
  const character = actor("E+");
  source("Item.first");
  source("Item.second");
  rewards = { swords: { r1: [{ choice: ["Item.first", "Item.second"] }] } };
  const wait = foundry.applications.api.DialogV2.wait;
  foundry.applications.api.DialogV2.wait = async () => {
    await character.setFlag(MODULE, "talents.swords", { rank: "E" });
    return "Item.first";
  };
  try {
    await claimRewards(character);
    assert.equal(character.items.length, 0);
    assert.equal(character.getFlag(MODULE, "rewardClaims.swords.r1"), undefined);
  } finally {
    foundry.applications.api.DialogV2.wait = wait;
  }
});

test("settings save validates item references and preserves separate talent/rank choices", async () => {
  reset();
  source("Item.sword");
  source("Item.fire", "spell");
  const inputs = [
    { value: " Item.sword ", dataset: { talent: "swords", rank: "r1" } },
    { value: "Item.fire", dataset: { talent: "reason", rank: "r3" } },
    { value: " ", dataset: { talent: "swords", rank: "r1" } }
  ];
  let saved;
  game.settings.set = async (_module, key, value) => {
    assert.equal(key, "rankRewards");
    saved = value;
  };
  let closed = false;
  const app = {
    element: { querySelectorAll: () => inputs },
    close: async () => { closed = true; }
  };
  await RewardSettings.save.call(app);
  assert.deepEqual(saved.swords.r1, ["Item.sword"]);
  assert.deepEqual(saved.reason.r3, ["Item.fire"]);
  assert.deepEqual(saved.swords.r0, []);
  assert.equal(closed, true);

  saved = undefined;
  closed = false;
  inputs.push({ value: "Item.sword", dataset: { talent: "swords", rank: "r1" } });
  await RewardSettings.save.call(app);
  assert.equal(saved, undefined);
  assert.equal(closed, false);
  assert.equal(errors.length, 1);
});

test("settings expose eight choices and grant a selected eighth reward", async () => {
  reset();
  const choices = Array.from({ length: 8 }, (_, index) => `Item.choice${index + 1}`);
  for (const uuid of choices) source(uuid);
  rewards = { swords: { r1: [{ choice: choices.slice(0, 5) }] } };
  const context = await new RewardSettings()._prepareContext();
  const row = context.talents.find((talent) => talent.id === "swords").ranks[1];
  assert.deepEqual(context.choiceNumbers, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(row.choices.map((choice) => choice.value), [...choices.slice(0, 5), "", "", ""]);
  const inputs = choices.map((value) => ({ value, dataset: { talent: "swords", rank: "r1" } }));
  game.settings.set = async (_module, _key, value) => { rewards = value; };
  await RewardSettings.save.call({
    element: { querySelectorAll: (selector) => selector === "[data-reward-input]"
      ? inputs : Array.from({ length: 7 }, () => ({ checked: true })).filter(() => selector.includes('"swords"') && selector.includes('"r1"')) },
    close: async () => {}
  });
  const restored = await new RewardSettings()._prepareContext();
  assert.deepEqual(restored.talents[0].ranks[1].choices.map((choice) => choice.value), choices);
  const character = actor("E+");
  selected.push(choices[7]);
  await claimRewards(character);
  assert.equal(prompts[0].items.length, 8);
  assert.equal(character.items[0].data.name, choices[7]);
});

test("settings save and reload adjacent links as choice groups", async () => {
  reset();
  const uuids = ["Item.a", "Item.b", "Item.c", "Item.d", "Item.e"];
  uuids.forEach((uuid) => source(uuid));
  const inputs = uuids.map((value) => ({ value, dataset: { talent: "faith", rank: "r3" } }));
  const links = [{ checked: true }, { checked: true }, { checked: false }, { checked: true }];
  const app = {
    element: { querySelectorAll: (selector) => {
      if (selector === "[data-reward-input]") return inputs;
      return selector.includes('data-talent="faith"') && selector.includes('data-rank="r3"') ? links : [];
    } },
    close: async () => {}
  };
  game.settings.set = async (_module, _key, value) => { rewards = value; };
  await RewardSettings.save.call(app);
  assert.deepEqual(rewards.faith.r3, [{ choice: ["Item.a", "Item.b", "Item.c"] }, { choice: ["Item.d", "Item.e"] }]);
  const context = await new RewardSettings()._prepareContext();
  const row = context.talents.find((talent) => talent.id === "faith").ranks[3];
  assert.deepEqual(row.choices.slice(0, 5).map((choice) => choice.value), uuids);
  assert.deepEqual(row.choices.slice(0, 5).map((choice) => choice.linked), [true, true, false, true, false]);

  inputs[1].value = "";
  const old = rewards;
  await RewardSettings.save.call(app);
  assert.equal(rewards, old);
  assert.match(errors[0], /THR.Rewards.InvalidLink/);
});

test("one linked bundle grants all its items with one notification and no prompt", async () => {
  reset();
  source("Item.nosferatu", "spell").name = "Nosferatu";
  source("Item.prowess").name = "Faith Prowess 2";
  rewards = { faith: { r3: [["Item.nosferatu", "Item.prowess"]] } };
  const character = actor();
  await editTalentField(character, "faith", "rank", "D+");
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.nosferatu", "Item.prowess"]);
  assert.equal(prompts.length, 0);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0], /Nosferatu, Faith Prowess 2/);
  assert.deepEqual(character.getFlag(MODULE, "rewardClaims.faith.r3"), {
    uuids: ["Item.nosferatu", "Item.prowess"]
  });
  await claimRewards(character);
  assert.equal(character.items.length, 2);
});

test("one item is chosen from a linked group, unlinked items are all granted, and choices can be previewed", async () => {
  reset();
  const first = source("Item.first");
  const spell = source("Item.spell", "spell");
  const prowess = source("Item.prowess");
  const opened = [];
  for (const item of [first, spell, prowess]) item.sheet = { render: () => opened.push(item.uuid) };
  rewards = { swords: { r1: [{ choice: ["Item.first", "Item.spell"] }, "Item.prowess"] } };
  const character = actor("E+");
  const wait = foundry.applications.api.DialogV2.wait;
  foundry.applications.api.DialogV2.wait = async (options) => {
    const listeners = {};
    const select = { value: "Item.first", addEventListener: (name, fn) => { listeners[name] = fn; } };
    const groups = [{ dataset: { previewGroup: "Item.first" } }, { dataset: { previewGroup: "Item.spell" } }];
    const root = {
      querySelector: () => select,
      querySelectorAll: () => groups,
      addEventListener: (name, fn) => { listeners[name] = fn; }
    };
    options.render(null, { element: root });
    assert.deepEqual(groups.map((group) => group.hidden), [false, true]);
    select.value = "Item.spell";
    listeners.change();
    assert.deepEqual(groups.map((group) => group.hidden), [true, false]);
    listeners.click({ target: { closest: () => ({ dataset: { rewardPreview: "Item.spell" } }) } });
    return select.value;
  };
  try {
    await claimRewards(character);
  } finally {
    foundry.applications.api.DialogV2.wait = wait;
  }
  assert.deepEqual(opened, ["Item.spell"]);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.spell", "Item.prowess"]);
  assert.deepEqual(prompts[0].items.map((item) => item.uuid), ["Item.first", "Item.spell"]);
});

test("deferring a linked choice grants the other items and offers the choice again", async () => {
  reset();
  for (const uuid of ["Item.a", "Item.b", "Item.c", "Item.d", "Item.e"]) source(uuid);
  rewards = { swords: { r1: [{ choice: ["Item.a", "Item.b", "Item.c"] }, "Item.d", "Item.e"] } };
  const character = actor("E+");
  selected.push(null);
  await claimRewards(character);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.d", "Item.e"]);
  assert.equal(character.getFlag(MODULE, "rewardClaims.swords.r1"), undefined);
  selected.push("Item.b");
  await claimRewards(character);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.d", "Item.e", "Item.b"]);
  assert.deepEqual(character.getFlag(MODULE, "rewardClaims.swords.r1").uuids, ["Item.b", "Item.d", "Item.e"]);
});

test("partially deleted bundle is restored on re-promotion without duplicating retained items", async () => {
  reset();
  source("Item.a");
  source("Item.b");
  rewards = { swords: { r1: [["Item.a", "Item.b"]] } };
  const character = actor();
  await editTalentField(character, "swords", "rank", "E+");
  character.items.splice(1, 1);
  await editTalentField(character, "swords", "rank", "E");
  await editTalentField(character, "swords", "rank", "E+");
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.a", "Item.b"]);
  assert.equal(prompts.length, 0);
  assert.match(notifications.at(-1), /Item.b/);
  assert.doesNotMatch(notifications.at(-1), /Item.a/);
});

test("a partial creation failure retries the chosen items without duplication or a new choice", async () => {
  reset();
  source("Item.a");
  source("Item.b");
  source("Item.other");
  rewards = { swords: { r1: [{ choice: ["Item.a", "Item.other"] }, "Item.b"] } };
  const character = actor("E+");
  const create = character.createEmbeddedDocuments;
  let fail = true;
  character.createEmbeddedDocuments = async function (type, documents) {
    if (documents[0].name === "Item.b" && fail) {
      fail = false;
      throw new Error("creation failed");
    }
    return create.call(this, type, documents);
  };
  selected.push("Item.a");
  await claimRewards(character);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.a"]);
  assert.equal(errors.length, 1);
  await claimRewards(character);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.a", "Item.b"]);
  assert.equal(prompts.length, 1);
});

test("a demotion during a bundle grant defers remaining items until rank is regained", async () => {
  reset();
  source("Item.a");
  source("Item.b");
  rewards = { swords: { r1: [["Item.a", "Item.b"]] } };
  const character = actor("E+");
  const create = character.createEmbeddedDocuments;
  character.createEmbeddedDocuments = async function (type, documents) {
    const result = await create.call(this, type, documents);
    if (documents[0].name === "Item.a") {
      await this.setFlag(MODULE, "talents.swords", { rank: "E" });
    }
    return result;
  };
  await claimRewards(character);
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.a"]);
  assert.equal(character.getFlag(MODULE, "rewardClaims.swords.r1"), undefined);
  await editTalentField(character, "swords", "rank", "E+");
  assert.deepEqual(character.items.map((item) => item.data.name), ["Item.a", "Item.b"]);
});

test("dropping world and compendium items fills only the target slot and saves them", async () => {
  reset();
  source("Item.sword");
  source("Compendium.world.items.Item.fire", "spell");
  const inputs = [
    { value: "Item.original", dataset: { talent: "swords", rank: "r1" } },
    { value: "", dataset: { talent: "swords", rank: "r1" } }
  ];
  const slots = inputs.map(rewardSlot);
  const listeners = {};
  const root = { dataset: {}, addEventListener: (name, handler) => { listeners[name] = handler; } };
  const app = new RewardSettings();
  app.element = {
    querySelector: (selector) => selector === ".thr-rewards-config"
      ? root : { addEventListener: () => {} },
    querySelectorAll: () => inputs
  };
  app.close = async () => {};
  app._onRender({}, {});
  const event = (input, payload) => {
    const slot = slots[inputs.indexOf(input)];
    return {
      target: { closest: () => slot },
      dataTransfer: { getData: () => JSON.stringify(payload) },
      preventDefault() { this.prevented = true; },
      stopPropagation() {}
    };
  };
  const first = event(inputs[0], { type: "Item", uuid: "Item.sword" });
  listeners.dragover(first);
  assert.equal(first.prevented, true);
  assert.equal(first.dataTransfer.dropEffect, "copy");
  await listeners.drop(first);
  await listeners.drop(event(inputs[1], { type: "Item", uuid: "Compendium.world.items.Item.fire" }));
  assert.deepEqual(inputs.map((input) => input.value), ["Item.sword", "Compendium.world.items.Item.fire"]);
  assert.equal(slots[0].name.textContent, "Item.sword");
  assert.equal(slots[0].image.src, "icons/Item.sword.webp");
  assert.equal(slots[1].name.textContent, "Compendium.world.items.Item.fire");
  let saved;
  game.settings.set = async (_module, _key, value) => { saved = value; };
  await RewardSettings.save.call(app);
  assert.deepEqual(saved.swords.r1, ["Item.sword", "Compendium.world.items.Item.fire"]);
  assert.deepEqual(warnings, []);
});

test("invalid drops do not overwrite a configured reward", async () => {
  reset();
  const input = { value: "Item.original" };
  const slot = rewardSlot(input);
  const app = new RewardSettings();
  const drop = (data) => app._onRewardDrop({
    target: { closest: () => slot },
    dataTransfer: { getData: () => data },
    preventDefault() {},
    stopPropagation() {}
  });
  source("Actor.hero.Item.owned").parent = { documentName: "Actor" };
  await drop("not json");
  await drop(JSON.stringify({ type: "Actor", uuid: "Actor.hero" }));
  await drop(JSON.stringify({ type: "Item" }));
  await drop(JSON.stringify({ type: "Item", uuid: "Item.missing" }));
  await drop(JSON.stringify({ type: "Item", uuid: "Actor.hero.Item.owned" }));
  assert.equal(input.value, "Item.original");
  assert.equal(warnings.length, 5);
});

test("a slow drop does not overwrite a newer drop or manual edit", async () => {
  reset();
  const slowItem = source("Item.slow");
  source("Item.fast");
  const input = { value: "" };
  const slot = rewardSlot(input);
  const app = new RewardSettings();
  const drop = (uuid) => app._onRewardDrop({
    target: { closest: () => slot },
    dataTransfer: { getData: () => JSON.stringify({ type: "Item", uuid }) },
    preventDefault() {},
    stopPropagation() {}
  });
  const originalFromUuid = globalThis.fromUuid;
  let resolveSlow;
  globalThis.fromUuid = (uuid) => uuid === "Item.slow"
    ? new Promise((resolve) => { resolveSlow = () => resolve(slowItem); })
    : originalFromUuid(uuid);
  try {
    let pending = drop("Item.slow");
    await drop("Item.fast");
    resolveSlow();
    await pending;
    assert.equal(input.value, "Item.fast");
    pending = drop("Item.slow");
    input.value = "Item.manuallyEdited";
    resolveSlow();
    await pending;
    assert.equal(input.value, "Item.manuallyEdited");
  } finally {
    globalThis.fromUuid = originalFromUuid;
  }
});

test("saving waits for an item drop to resolve", async () => {
  reset();
  const item = source("Item.slow");
  const input = { value: "", dataset: { talent: "swords", rank: "r1" } };
  const slot = rewardSlot(input);
  const listeners = {};
  const root = { dataset: {}, addEventListener: (name, handler) => { listeners[name] = handler; } };
  const app = new RewardSettings();
  app.element = {
    querySelector: (selector) => selector === ".thr-rewards-config"
      ? root : { addEventListener: () => {} },
    querySelectorAll: () => [input]
  };
  app.close = async () => {};
  app._onRender({}, {});
  const originalFromUuid = globalThis.fromUuid;
  let resolveDrop;
  let saved;
  globalThis.fromUuid = (uuid) => uuid === "Item.slow"
    ? new Promise((resolve) => { resolveDrop = () => resolve(item); })
    : originalFromUuid(uuid);
  game.settings.set = async (_module, _key, value) => { saved = value; };
  try {
    const pending = listeners.drop({
      target: { closest: () => slot },
      dataTransfer: { getData: () => JSON.stringify({ type: "Item", uuid: "Item.slow" }) },
      preventDefault() {},
      stopPropagation() {}
    });
    const saving = RewardSettings.save.call(app);
    globalThis.fromUuid = originalFromUuid;
    resolveDrop();
    await Promise.all([pending, saving]);
    assert.deepEqual(saved.swords.r1, ["Item.slow"]);
  } finally {
    globalThis.fromUuid = originalFromUuid;
  }
});

test("settings show item metadata for saved UUIDs and retain unavailable references", async () => {
  reset();
  const item = source("Item.sword");
  item.name = "Sword Prowess";
  item.img = "icons/sword.webp";
  rewards = { swords: { r1: ["Item.sword", "Item.missing"] } };
  const context = await new RewardSettings()._prepareContext();
  const choices = context.talents[0].ranks[1].choices;
  assert.equal(choices[0].name, "Sword Prowess");
  assert.equal(choices[0].img, "icons/sword.webp");
  assert.equal(choices[0].value, "Item.sword");
  assert.equal(choices[1].name, "THR.Rewards.Unavailable");
  assert.equal(choices[1].value, "Item.missing");
  assert.equal(choices[2].name, "THR.Rewards.EmptySlot");
});

test("editing or clearing a UUID updates the displayed item", async () => {
  reset();
  const item = source("Item.sword");
  item.name = "Sword Prowess";
  const input = { value: "Item.sword" };
  const slot = rewardSlot(input);
  const listeners = {};
  const root = { dataset: {}, addEventListener: (name, handler) => { listeners[name] = handler; } };
  const app = new RewardSettings();
  app.element = {
    querySelector: (selector) => selector === ".thr-rewards-config"
      ? root : { addEventListener: () => {} }
  };
  app._onRender({}, {});
  listeners.change({ target: { closest: () => input } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(slot.name.textContent, "Sword Prowess");
  assert.equal(slot.image.hidden, false);
  input.value = "Item.missing";
  listeners.change({ target: { closest: () => input } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(slot.name.textContent, "THR.Rewards.Unavailable");
  assert.equal(input.value, "Item.missing");
  listeners.click({ target: { closest: () => ({ closest: () => slot }) } });
  assert.equal(input.value, "");
  assert.equal(slot.name.textContent, "THR.Rewards.EmptySlot");
  assert.equal(slot.image.hidden, true);
});
