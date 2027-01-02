import { MODULE_ID, SUPPORTED_ACTOR_TYPES, EARNABLE_SKILL_TYPE } from "./config.js";

const EQUIPPED = "equipped";
const PERSONAL = "personalAbility";
const PLACEHOLDER = "equippedSkill";
const ICON_OWNER = "equippedSkillIcon";
const LIMIT = 5;
const queues = new WeakMap();
// Must be a new object each time: Foundry writes the target's parent into it.
const syncOption = () => ({ thrEquippedSkillSync: true });

function placeholders(actor, itemId) {
  return actor.effects.filter((effect) => {
    const marked = effect.getFlag(MODULE_ID, PLACEHOLDER);
    return itemId ? marked === itemId : Boolean(marked);
  });
}

function equippedIds(actor) {
  // Actors equipped before the list was stored only have placeholder effects.
  const ids = actor.getFlag(MODULE_ID, EQUIPPED)
    ?? placeholders(actor).map((effect) => effect.getFlag(MODULE_ID, PLACEHOLDER));
  return [...new Set(ids)].filter((id) => id !== personalId(actor) && actor.items.get(id)?.type === "feat");
}

function personalId(actor) {
  const id = actor.getFlag(MODULE_ID, PERSONAL);
  return actor.items.get(id)?.type === "feat" ? id : null;
}

function isEarnableSkill(item) {
  return item.system?.type?.value === EARNABLE_SKILL_TYPE;
}

// Effects the feature applies to its own actor, as opposed to ones used on targets.
function passiveEffects(item) {
  const riders = item.getFlag?.("dnd5e", "riders.effect") ?? [];
  return [...item.effects].filter((effect) =>
    effect.transfer !== false && effect.type !== "enchantment" && !riders.includes(effect.id));
}

function queue(actor, operation) {
  const previous = queues.get(actor) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  queues.set(actor, current);
  current.finally(() => {
    if (queues.get(actor) === current) queues.delete(actor);
  }).catch(() => {});
  return current;
}

function report(error) {
  console.error(`${MODULE_ID} | Equipped skill error`, error);
  ui.notifications.error(game.i18n.format("THR.Equipped.Error", { error: error.message }));
}

async function syncEffects(item, equipped) {
  const earnable = isEarnableSkill(item);
  for (const effect of passiveEffects(item)) {
    const owned = effect.getFlag(MODULE_ID, ICON_OWNER) === item.id;
    const changes = {};
    if (earnable && effect.disabled === equipped) changes.disabled = !equipped;
    if (equipped && (earnable || !effect.disabled)
        && (!owned || effect.showIcon !== CONST.ACTIVE_EFFECT_SHOW_ICON.ALWAYS)) {
      changes.showIcon = CONST.ACTIVE_EFFECT_SHOW_ICON.ALWAYS;
      changes[`flags.${MODULE_ID}.${ICON_OWNER}`] = item.id;
    } else if (!equipped && owned) {
      changes.showIcon = CONST.ACTIVE_EFFECT_SHOW_ICON.NEVER;
      changes[`flags.${MODULE_ID}.-=${ICON_OWNER}`] = null;
    }
    if (Object.keys(changes).length) await effect.update(changes, syncOption());
  }
}

async function syncPlaceholder(actor, item, equipped) {
  const passives = passiveEffects(item);
  // Equipping enables an Earnable Skill's passive; other features keep theirs as set.
  const needed = equipped && (isEarnableSkill(item)
    ? !passives.length
    : !passives.some((effect) => !effect.disabled));
  const [current, ...extra] = placeholders(actor, item.id);
  for (const effect of extra) await effect.delete(syncOption());
  if (!needed) {
    if (current) await current.delete(syncOption());
  } else if (!current) {
    const created = await actor.createEmbeddedDocuments("ActiveEffect", [{
      name: item.name,
      img: item.img,
      origin: item.uuid,
      showIcon: CONST.ACTIVE_EFFECT_SHOW_ICON.ALWAYS,
      flags: { [MODULE_ID]: { [PLACEHOLDER]: item.id } }
    }], syncOption());
    if (!created?.length) throw new Error(game.i18n.localize("THR.Equipped.CreateFailed"));
  } else if (current.name !== item.name || current.img !== item.img) {
    await current.update({ name: item.name, img: item.img }, syncOption());
  }
}

// Make the actor's effects match its equipped list. Safe to run repeatedly.
async function applyEquipment(actor) {
  const equipped = equippedIds(actor);
  // Saved first, because older placeholders may be removed below.
  if (actor.getFlag(MODULE_ID, EQUIPPED) === undefined && equipped.length) {
    await actor.setFlag(MODULE_ID, EQUIPPED, equipped);
  }
  for (const effect of placeholders(actor)) {
    if (!actor.items.get(effect.getFlag(MODULE_ID, PLACEHOLDER))) await effect.delete(syncOption());
  }
  for (const item of [...actor.items]) {
    if (item.type !== "feat") continue;
    const isEquipped = equipped.includes(item.id) || personalId(actor) === item.id;
    await syncEffects(item, isEquipped);
    await syncPlaceholder(actor, item, isEquipped);
  }
}

export function syncEquippedSkills(actor) {
  if (!actor?.isOwner || !SUPPORTED_ACTOR_TYPES.includes(actor.type)) return Promise.resolve();
  return queue(actor, () => applyEquipment(actor));
}

function assertOwner(actor) {
  if (!actor.isOwner) throw new Error(game.i18n.localize("THR.Equipped.NoPermission"));
}

export function equipSkill(actor, item, personal = false) {
  return queue(actor, async () => {
    assertOwner(actor);
    if (item?.type !== "feat" || item.parent !== actor || actor.items.get(item.id) !== item) {
      throw new Error(game.i18n.localize("THR.Equipped.InvalidItem"));
    }
    const equipped = equippedIds(actor);
    const currentPersonal = personalId(actor);
    if (personal) {
      if (currentPersonal && currentPersonal !== item.id) {
        throw new Error(game.i18n.localize("THR.Equipped.PersonalFull"));
      }
      if (equipped.includes(item.id)) throw new Error(game.i18n.localize("THR.Equipped.AlreadyEquipped"));
      if (currentPersonal !== item.id) await actor.setFlag(MODULE_ID, PERSONAL, item.id);
    } else if (currentPersonal === item.id) {
      throw new Error(game.i18n.localize("THR.Equipped.AlreadyEquipped"));
    } else if (!equipped.includes(item.id)) {
      if (equipped.length >= LIMIT) throw new Error(game.i18n.localize("THR.Equipped.Full"));
      await actor.setFlag(MODULE_ID, EQUIPPED, [...equipped, item.id]);
    }
    await applyEquipment(actor);
  });
}

export function unequipSkill(actor, itemId) {
  return queue(actor, async () => {
    assertOwner(actor);
    if (actor.getFlag(MODULE_ID, PERSONAL) === itemId) {
      await actor.setFlag(MODULE_ID, PERSONAL, null);
    }
    await actor.setFlag(MODULE_ID, EQUIPPED, equippedIds(actor).filter((id) => id !== itemId));
    await applyEquipment(actor);
  });
}

// The actor affected by a document change that this user made.
function changedActor(document, options, userId) {
  if (options?.thrEquippedSkillSync || userId !== game.user.id) return null;
  const parent = document.parent;
  return parent?.documentName === "Item" ? parent.parent : parent;
}

function onChange(document, options, userId) {
  const actor = changedActor(document, options, userId);
  if (actor) syncEquippedSkills(actor).catch(report);
}

function refresh(sheet) {
  return sheet.render({ parts: ["features"] });
}

async function renderSection(sheet, html) {
  const actor = sheet.actor;
  if (!SUPPORTED_ACTOR_TYPES.includes(actor?.type)) return;
  const root = html.querySelector('[data-application-part="features"]');
  if (!root || root.querySelector(".thr-equipped-skills")) return;
  syncEquippedSkills(actor).catch(report);
  const skills = equippedIds(actor).map((id) => actor.items.get(id));
  const personal = actor.items.get(personalId(actor));
  const content = await foundry.applications.handlebars.renderTemplate(
    `modules/${MODULE_ID}/templates/equipped-skills.hbs`,
    { skills, personal, editable: actor.isOwner, count: skills.length, limit: LIMIT }
  );
  if (!root.isConnected || root.querySelector(".thr-equipped-skills")) return;
  root.insertAdjacentHTML("afterbegin", content);
  const section = root.querySelector(".thr-equipped-skills");
  if (!actor.isOwner) return;
  section.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
  });
  section.addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
      if (data?.type !== "Item" || typeof data.uuid !== "string") {
        throw new Error(game.i18n.localize("THR.Equipped.InvalidItem"));
      }
      const item = await fromUuid(data.uuid);
      await equipSkill(actor, item, Boolean(event.target.closest("[data-thr-personal-slot]")));
      await refresh(sheet);
    } catch (error) {
      report(error);
      await refresh(sheet);
    }
  });
  section.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-thr-unequip]");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      await unequipSkill(actor, button.dataset.thrUnequip);
      await refresh(sheet);
    } catch (error) {
      report(error);
      await refresh(sheet);
    }
  });
}

export function registerEquippedSkills() {
  Hooks.on("renderActorSheetV2", (sheet, html) => {
    renderSection(sheet, html).catch(report);
  });
  Hooks.once("ready", () => {
    if (!game.users.activeGM?.isSelf) return;
    for (const actor of game.actors) syncEquippedSkills(actor).catch(report);
  });
  Hooks.on("createItem", (item, options, userId) => onChange(item, options, userId));
  Hooks.on("updateItem", (item, _changes, options, userId) => onChange(item, options, userId));
  Hooks.on("deleteItem", (item, options, userId) => onChange(item, options, userId));
  Hooks.on("createActiveEffect", (effect, options, userId) => onChange(effect, options, userId));
  Hooks.on("updateActiveEffect", (effect, _changes, options, userId) => onChange(effect, options, userId));
  Hooks.on("deleteActiveEffect", (effect, options, userId) => {
    const actor = changedActor(effect, options, userId);
    if (!actor) return;
    // Deleting a placeholder by hand unequips its feature.
    const itemId = effect.getFlag(MODULE_ID, PLACEHOLDER);
    (itemId ? unequipSkill(actor, itemId) : syncEquippedSkills(actor)).catch(report);
  });
}
