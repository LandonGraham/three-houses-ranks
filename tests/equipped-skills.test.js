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
const addHook = (name, fn) => { hooks[name] = fn; };
globalThis.Hooks = { on: addHook, once: addHook };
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

const { equipSkill, unequipSkill, syncEquippedSkills, registerEquippedSkills } = await import("../scripts/equipped-skills.js");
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
    flags: {},
    getFlag(_scope, key) { return this.flags[key]; },
    async setFlag(_scope, key, value) { this.flags[key] = value; },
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

function makeFeature(actor, id, type = "feat", subtype = "class") {
  const item = { system: { type: { value: subtype } }, id, name: id, img: `${id}.png`, uuid: `${actor.uuid}.Item.${id}`,
    type, documentName: "Item", parent: actor, effects: collection() };
  actor.items.push(item);
  return item;
}

function makeEffect(parent, data = {}) {
  const flags = structuredClone(data.flags ?? {});
  return {
    parent, origin: data.origin, name: data.name, img: data.img,
    showIcon: data.showIcon ?? 1, disabled: data.disabled ?? false, transfer: data.transfer ?? true,
    changes: data.changes ?? [],
    getFlag: (scope, key) => flags[scope]?.[key],
    async update(changes) {
      if ("showIcon" in changes) this.showIcon = changes.showIcon;
      if ("disabled" in changes) this.disabled = changes.disabled;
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

const EARNABLE = "threeHousesRanksEarnableSkill";
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("actors synced together never share operation options", async () => {
  const effects = [];
  for (const type of ["character", "npc"]) {
    const item = makeFeature(makeActor(type), "skill", "feat", EARNABLE);
    const effect = makeEffect(item);
    const update = effect.update;
    // Like Foundry, write the parent into the options and read it back later.
    effect.update = async function (changes, operation) {
      operation.parent = item;
      await settle();
      assert.equal(operation.parent, item);
      await update.call(this, changes);
    };
    item.effects.push(effect);
    effects.push({ actor: item.parent, effect });
  }
  await Promise.all(effects.map(({ actor }) => syncEquippedSkills(actor)));
  assert.deepEqual(effects.map(({ effect }) => effect.disabled), [true, true]);
});

function makeSkill(actor, id, ...effects) {
  const item = makeFeature(actor, id, "feat", EARNABLE);
  for (const data of effects) item.effects.push(makeEffect(item, data));
  return item;
}

test("an Earnable Skill's own passive is toggled without adding a second effect", async () => {
  for (const type of ["character", "npc"]) {
    const actor = makeActor(type);
    const item = makeSkill(actor, "Reason Lv 3", { changes: ["dc+1"] }, { transfer: false });
    const [passive, onTarget] = item.effects;
    hooks.createItem(item, {}, "owner");
    await settle();
    assert.equal(passive.disabled, true);

    await equipSkill(actor, item);
    assert.equal(passive.disabled, false);
    assert.equal(passive.showIcon, 2);
    assert.equal(actor.effects.length, 0);
    assert.equal(onTarget.showIcon, 1);

    await unequipSkill(actor, item.id);
    assert.equal(passive.disabled, true);
    assert.equal(actor.effects.length, 0);
    assert.deepEqual(passive.changes, ["dc+1"]);

    passive.disabled = false;
    hooks.updateActiveEffect(passive, {}, {}, "owner");
    await settle();
    assert.equal(passive.disabled, true);
  }
});

test("a skill without a passive gets an icon-only effect only while equipped", async () => {
  const actor = makeActor();
  const item = makeSkill(actor, "plain");
  await equipSkill(actor, item);
  await equipSkill(actor, item);
  assert.equal(actor.effects.length, 1);
  assert.equal(actor.effects[0].showIcon, 2);
  assert.equal(actor.effects[0].name, item.name);
  assert.equal(actor.effects[0].img, item.img);
  assert.deepEqual(actor.effects[0].changes, []);

  // A passive added later replaces the placeholder.
  item.effects.push(makeEffect(item));
  hooks.createActiveEffect(item.effects[0], {}, "owner");
  await settle();
  assert.equal(actor.effects.length, 0);
  assert.equal(item.effects[0].showIcon, 2);
  await unequipSkill(actor, item.id);
  assert.equal(actor.effects.length, 0);
});

test("other features keep their effects' enabled state", async () => {
  const actor = makeActor();
  const item = makeFeature(actor, "classFeature");
  item.effects.push(makeEffect(item));
  const disabled = makeFeature(actor, "off");
  disabled.effects.push(makeEffect(disabled, { disabled: true }));
  await equipSkill(actor, item);
  await equipSkill(actor, disabled);
  assert.equal(item.effects[0].showIcon, 2);
  assert.equal(disabled.effects[0].disabled, true);
  assert.equal(actor.effects.length, 1);
  await unequipSkill(actor, item.id);
  await unequipSkill(actor, disabled.id);
  assert.equal(item.effects[0].disabled, false);
  assert.equal(item.effects[0].showIcon, 0);
  assert.equal(actor.effects.length, 0);
});

test("a duplicate icon from the previous version is removed and the skill stays equipped", async () => {
  const actor = makeActor();
  const item = makeSkill(actor, "Reason Lv 3", {});
  actor.effects.push(makeEffect(actor, { flags: { [MODULE]: { equippedSkill: item.id } } }));
  hooks.updateItem(item, {}, {}, "owner");
  await settle();
  assert.equal(actor.effects.length, 0);
  assert.deepEqual(actor.flags.equipped, [item.id]);
  assert.equal(item.effects[0].disabled, false);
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

test("the personal ability slot is independent and uses the same effects on characters and NPCs", async () => {
  for (const type of ["character", "npc"]) {
    const actor = makeActor(type);
    const skills = Array.from({ length: 5 }, (_, i) => makeSkill(actor, `skill${i}`));
    for (const skill of skills) await equipSkill(actor, skill);
    const personal = makeSkill(actor, "personal", { disabled: true });
    await equipSkill(actor, personal, true);
    assert.equal(actor.flags.personalAbility, personal.id);
    assert.equal(actor.flags.equipped.length, 5);
    assert.equal(personal.effects[0].disabled, false);
    assert.equal(personal.effects[0].showIcon, 2);
    await syncEquippedSkills(actor);
    assert.equal(personal.effects[0].disabled, false);
    await unequipSkill(actor, personal.id);
    assert.equal(personal.effects[0].disabled, true);
    assert.equal(actor.flags.personalAbility, null);
    assert.equal(actor.flags.equipped.length, 5);
  }
});

test("personal slot enforces ownership, single occupancy and no duplicate features", async () => {
  const actor = makeActor();
  const other = makeActor();
  await assert.rejects(equipSkill(actor, makeFeature(other, "foreign"), true), /InvalidItem/);
  await assert.rejects(equipSkill(actor, makeFeature(actor, "spell", "spell"), true), /InvalidItem/);
  const personal = makeFeature(actor, "personal");
  const skill = makeFeature(actor, "skill");
  await equipSkill(actor, personal, true);
  assert.equal(actor.effects.length, 1);
  await assert.rejects(equipSkill(actor, skill, true), /PersonalFull/);
  await assert.rejects(equipSkill(actor, personal), /AlreadyEquipped/);
  await equipSkill(actor, skill);
  await unequipSkill(actor, personal.id);
  assert.equal(actor.effects.length, 1);
  await assert.rejects(equipSkill(actor, skill, true), /AlreadyEquipped/);
  actor.isOwner = false;
  await assert.rejects(equipSkill(actor, personal, true), /NoPermission/);
});

test("personal ability placeholders do not become legacy skill slots and can be removed manually", async () => {
  const actor = makeActor();
  const item = makeSkill(actor, "personal");
  await equipSkill(actor, item, true);
  await syncEquippedSkills(actor);
  assert.equal(actor.flags.equipped, undefined);
  const marker = actor.effects[0];
  await marker.delete();
  hooks.deleteActiveEffect(marker, {}, "owner");
  await settle();
  assert.equal(actor.flags.personalAbility, null);
  assert.deepEqual(actor.flags.equipped, []);
});

test("legacy equipped skills are preserved when adding a personal ability", async () => {
  const actor = makeActor();
  const oldSkill = makeSkill(actor, "old");
  actor.effects.push(makeEffect(actor, { flags: { [MODULE]: { equippedSkill: oldSkill.id } } }));
  const personal = makeSkill(actor, "personal");
  await equipSkill(actor, personal, true);
  assert.deepEqual(actor.flags.equipped, [oldSkill.id]);
  assert.equal(actor.flags.personalAbility, personal.id);
  await unequipSkill(actor, personal.id);
  assert.deepEqual(actor.flags.equipped, [oldSkill.id]);
  assert.equal(actor.effects.length, 1);
});

test("deleting a personal ability clears its placeholder and allows a replacement", async () => {
  const actor = makeActor();
  const item = makeSkill(actor, "personal");
  await equipSkill(actor, item, true);
  actor.items.splice(actor.items.indexOf(item), 1);
  hooks.deleteItem(item, {}, "owner");
  await settle();
  assert.equal(actor.effects.length, 0);
  const replacement = makeSkill(actor, "replacement");
  await equipSkill(actor, replacement, true);
  assert.equal(actor.flags.personalAbility, replacement.id);
});

test("deleting an equipped feature removes its placeholder and frees the slot", async () => {
  const actor = makeActor();
  const item = makeFeature(actor, "skill");
  await equipSkill(actor, item);
  actor.items.splice(0, 1);
  hooks.deleteItem(item, {}, "owner");
  await settle();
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
  effect.update = update;
  await equipSkill(actor, item);
  assert.equal(actor.effects.length, 0);
  assert.equal(effect.showIcon, 2);
});

test("deleting a placeholder by hand unequips the feature", async () => {
  const actor = makeActor();
  const item = makeFeature(actor, "skill");
  await equipSkill(actor, item);
  const marker = actor.effects[0];
  await marker.delete();
  hooks.deleteActiveEffect(marker, {}, "owner");
  await settle();
  assert.deepEqual(actor.flags.equipped, []);
  assert.equal(actor.effects.length, 0);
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
  const event = { target: { closest: () => null }, data: { type: "Item", uuid: item.uuid }, preventDefault() {}, stopPropagation() { this.stopped = true; } };
  await listeners.drop(event);
  assert.equal(event.stopped, true);
  assert.equal(actor.effects.length, 1);
  await listeners.click({
    target: { closest: () => ({ dataset: { thrUnequip: item.id } }) },
    preventDefault() {}, stopPropagation() {}
  });
  assert.equal(actor.effects.length, 0);
  assert.equal(refreshed, 2);
  const personal = makeFeature(actor, "personal");
  resolved = personal;
  await listeners.drop({
    target: { closest: () => ({}) }, data: { type: "Item", uuid: personal.uuid },
    preventDefault() {}, stopPropagation() {}
  });
  assert.equal(actor.flags.personalAbility, personal.id);
  assert.deepEqual(actor.flags.equipped, []);
  await listeners.click({
    target: { closest: () => ({ dataset: { thrUnequip: personal.id } }) },
    preventDefault() {}, stopPropagation() {}
  });
  assert.equal(actor.flags.personalAbility, null);
  assert.equal(refreshed, 4);
});

test("sheet render receives empty and occupied slot state after equipping and unequipping", async () => {
  const actor = makeActor();
  const skill = makeFeature(actor, "skill");
  const personal = makeFeature(actor, "personal");
  const root = {
    isConnected: true,
    querySelector: () => null,
    insertAdjacentHTML: () => {}
  };
  // Rendering is stopped after the template context is prepared.
  const html = { querySelector: () => root };
  const sheet = { actor: { ...actor, isOwner: false }, render: async () => {} };
  async function render() {
    hooks.renderActorSheetV2(sheet, html);
    await settle();
  }
  await render();
  assert.equal(rendered.count, 0);
  assert.equal(rendered.personal, undefined);
  await equipSkill(actor, skill);
  await equipSkill(actor, personal, true);
  await render();
  assert.equal(rendered.count, 1);
  assert.equal(rendered.personal, personal);
  await unequipSkill(actor, skill.id);
  await unequipSkill(actor, personal.id);
  await render();
  assert.equal(rendered.count, 0);
  assert.equal(rendered.personal, undefined);
});
