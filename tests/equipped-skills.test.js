import test from "node:test";
import assert from "node:assert/strict";

globalThis.CONST = { ACTIVE_EFFECT_SHOW_ICON: { NEVER: 0, ALWAYS: 2 } };
globalThis.game = {
  user: { id: "owner" },
  i18n: { localize: (key) => key, format: (key, data) => `${key} ${JSON.stringify(data)}` }
};
const errors = [];
globalThis.ui = { notifications: { error: (message) => errors.push(message) } };
const hooks = {};
globalThis.Hooks = { on: (name, fn) => { hooks[name] = fn; } };
globalThis.foundry = { applications: {
  handlebars: { renderTemplate: async (_path, context) => {
    rendered = context;
    return "<section></section>";
  } },
  ux: { TextEditor: { implementation: { getDragEventData: (event) => event.data } } }
} };
let rendered;
let resolved;
globalThis.fromUuid = async () => resolved;

const { equipSkill, unequipSkill, registerEquippedSkills } = await import("../scripts/equipped-skills.js");
registerEquippedSkills();
const MODULE = "three-houses-ranks";

function collection(values = []) {
  values.get = (id) => values.find((value) => value.id === id);
  return values;
}

function makeActor(type = "character") {
  const actor = {
    type, documentName: "Actor", isOwner: true, uuid: `Actor.${type}`,
    items: collection(), effects: collection(),
    *allApplicableEffects() {
      yield* this.effects;
      for (const item of this.items) {
        yield* item.effects.filter((effect) => effect.transfers);
      }
    },
    async createEmbeddedDocuments(type, documents) {
      assert.equal(type, "ActiveEffect");
      return documents.map((data) => {
        const effect = makeEffect(actor, data);
        actor.effects.push(effect);
        return effect;
      });
    }
  };
  return actor;
}

function makeFeature(actor, id, type = "feat") {
  const item = { id, name: id, img: `${id}.png`, uuid: `${actor.uuid}.Item.${id}`,
    type, documentName: "Item", parent: actor, effects: collection() };
  actor.items.push(item);
  return item;
}

function makeEffect(parent, data = {}) {
  const flags = structuredClone(data.flags ?? {});
  return {
    parent, origin: data.origin, name: data.name, img: data.img,
    showIcon: data.showIcon ?? 1, active: data.active ?? true, transfers: data.transfers ?? true,
    getFlag: (scope, key) => flags[scope]?.[key],
    async update(changes) {
      if ("showIcon" in changes) this.showIcon = changes.showIcon;
      for (const [key, value] of Object.entries(changes)) {
        if (key === `flags.${MODULE}.equippedSkillIcon`) {
          (flags[MODULE] ??= {}).equippedSkillIcon = value;
        }
        if (key === `flags.${MODULE}.-=equippedSkillIcon`) delete flags[MODULE].equippedSkillIcon;
      }
    },
    async delete() {
      parent.effects.splice(parent.effects.indexOf(this), 1);
    }
  };
}

test("characters and NPCs equip features and show only already-active effects", async () => {
  for (const type of ["character", "npc"]) {
    const actor = makeActor(type);
    const item = makeFeature(actor, "skill");
    const active = makeEffect(item);
    const inactive = makeEffect(item, { active: false });
    const itemOnly = makeEffect(item, { transfers: false });
    const applied = makeEffect(actor, { origin: item.uuid });
    const unrelated = makeEffect(actor, { origin: "Item.other" });
    item.effects.push(active, inactive, itemOnly);
    actor.effects.push(applied, unrelated);

    await equipSkill(actor, item);
    const marker = actor.effects.find((effect) => effect.getFlag(MODULE, "equippedSkill") === item.id);
    assert.equal(marker.showIcon, 2);
    assert.equal(marker.name, item.name);
    assert.equal(marker.img, item.img);
    assert.equal(active.showIcon, 2);
    assert.equal(applied.showIcon, 2);
    assert.equal(inactive.showIcon, 1);
    assert.equal(itemOnly.showIcon, 1);
    assert.equal(unrelated.showIcon, 1);
    await equipSkill(actor, item);
    assert.equal(actor.effects.filter((effect) => effect.getFlag(MODULE, "equippedSkill")).length, 1);

    await unequipSkill(actor, item.id);
    assert.equal(active.showIcon, 0);
    assert.equal(applied.showIcon, 0);
    assert.equal(inactive.showIcon, 1);
    assert.equal(itemOnly.showIcon, 1);
    assert.equal(unrelated.showIcon, 1);
    assert.equal(actor.effects.includes(marker), false);
    assert.equal(actor.items.get(item.id), item);
  }
});

test("only owned features are accepted and the limit survives simultaneous requests", async () => {
  const actor = makeActor();
  const other = makeActor("npc");
  await assert.rejects(equipSkill(actor, makeFeature(other, "foreign")), /InvalidItem/);
  await assert.rejects(equipSkill(actor, makeFeature(actor, "spell", "spell")), /InvalidItem/);
  const features = Array.from({ length: 6 }, (_, index) => makeFeature(actor, `feature${index}`));
  const results = await Promise.allSettled(features.map((item) => equipSkill(actor, item)));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 5);
  assert.match(results[5].reason.message, /Full/);
  actor.isOwner = false;
  await assert.rejects(unequipSkill(actor, features[0].id), /NoPermission/);
});

test("newly activated effects become visible and deletion removes the marker", async () => {
  const actor = makeActor();
  const item = makeFeature(actor, "skill");
  await equipSkill(actor, item);
  const effect = makeEffect(item, { active: false });
  item.effects.push(effect);
  effect.active = true;
  hooks.updateActiveEffect(effect, {}, {}, "owner");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(effect.showIcon, 2);
  actor.items.splice(actor.items.indexOf(item), 1);
  hooks.deleteItem(item, {}, "owner");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(actor.effects.length, 0);
  assert.deepEqual(errors, []);
});

test("retrying a partial equip repairs visibility without duplicating the marker", async () => {
  const actor = makeActor();
  const item = makeFeature(actor, "skill");
  const effect = makeEffect(item);
  item.effects.push(effect);
  const update = effect.update;
  effect.update = async () => { throw new Error("write failed"); };
  await assert.rejects(equipSkill(actor, item), /write failed/);
  assert.equal(actor.effects.length, 1);
  effect.update = update;
  await equipSkill(actor, item);
  assert.equal(actor.effects.length, 1);
  assert.equal(effect.showIcon, 2);
});

test("deleting an equipped marker manually hides the feature's effects", async () => {
  const actor = makeActor();
  const item = makeFeature(actor, "skill");
  const effect = makeEffect(item);
  item.effects.push(effect);
  await equipSkill(actor, item);
  const marker = actor.effects[0];
  await marker.delete();
  hooks.deleteActiveEffect(marker, {}, "owner");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(effect.showIcon, 0);
});

test("features section accepts drops and removes features without passing the drop to the sheet", async () => {
  const actor = makeActor();
  const item = makeFeature(actor, "skill");
  const listeners = {};
  const section = { addEventListener: (name, callback) => { listeners[name] = callback; } };
  let inserted = false;
  const root = {
    isConnected: true,
    querySelector: () => inserted ? section : null,
    insertAdjacentHTML: () => { inserted = true; }
  };
  let refreshed = 0;
  const sheet = { actor, render: async () => { refreshed++; } };
  hooks.renderActorSheetV2(sheet, { querySelector: () => root });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(rendered.limit, 5);
  resolved = item;
  const event = { data: { type: "Item", uuid: item.uuid }, preventDefault() {}, stopPropagation() { this.stopped = true; } };
  await listeners.drop(event);
  assert.equal(event.stopped, true);
  assert.equal(actor.effects.length, 1);
  await listeners.click({
    target: { closest: () => ({ dataset: { thrUnequip: item.id } }) },
    preventDefault() {}, stopPropagation() {}
  });
  assert.equal(actor.effects.length, 0);
  assert.equal(refreshed, 2);
});
