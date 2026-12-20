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
globalThis.game = {
  user: {},
  settings: { get: (_module, key) => key === "rankRewards" ? rewards : 12 },
  i18n: { localize: (key) => key, format: (key, data) => `${key} ${JSON.stringify(data)}` }
};
globalThis.ui = { notifications: {
  error: (message) => errors.push(message),
  warn: (message) => warnings.push(message),
  info: () => {}
} };
globalThis.Hooks = { callAll: () => {} };
globalThis.fromUuid = async (uuid) => sources.get(uuid);

const { claimRewards } = await import("../scripts/rewards.js");
const { commitAllocation, editTalentField, promoteTalent } = await import("../scripts/actor-data.js");
const { RewardSettings } = await import("../scripts/reward-settings.js");
const MODULE = "three-houses-ranks";

function reset() {
  rewards = {};
  selected = [];
  prompts = [];
  sources = new Map();
  errors = [];
  warnings = [];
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
  rewards = { swords: { r0: ["Item.sword"] }, reason: { r0: ["Item.fire", "Item.wind"] } };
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
  rewards = { swords: { r0: ["Item.sword"] }, reason: { r0: ["Item.fire", "Item.wind"] } };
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
  rewards = { swords: { r1: ["Item.eplus"], r3: ["Item.spell", "Item.weapon"] } };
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
  rewards = { swords: { r1: ["Item.first", "Item.second"] } };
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
  rewards = { swords: { r1: ["Item.first", "Item.missing"] } };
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
  rewards = { swords: { r1: ["Item.first", "Item.second"] } };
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
  rewards = { swords: { r1: choices.slice(0, 5) } };
  const context = await new RewardSettings()._prepareContext();
  const row = context.talents.find((talent) => talent.id === "swords").ranks[1];
  assert.deepEqual(context.choiceNumbers, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(row.choices.map((choice) => choice.value), [...choices.slice(0, 5), "", "", ""]);
  const inputs = choices.map((value) => ({ value, dataset: { talent: "swords", rank: "r1" } }));
  game.settings.set = async (_module, _key, value) => { rewards = value; };
  await RewardSettings.save.call({
    element: { querySelectorAll: () => inputs },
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
