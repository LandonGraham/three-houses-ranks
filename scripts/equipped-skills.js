import { MODULE_ID, SUPPORTED_ACTOR_TYPES } from "./config.js";

const MARKER = "equippedSkill";
const ICON_OWNER = "equippedSkillIcon";
const LIMIT = 5;
const queues = new WeakMap();
const syncOption = { thrEquippedSkillSync: true };

function markerFor(actor, itemId) {
  return actor.effects.find((effect) => effect.getFlag(MODULE_ID, MARKER) === itemId);
}

function featureEffects(actor, item) {
  return [...actor.allApplicableEffects()].filter((effect) =>
    !effect.getFlag(MODULE_ID, MARKER)
    && (effect.parent === item || effect.origin === item.uuid || effect.origin?.startsWith(`${item.uuid}.`))
  );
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

async function showActiveIcons(actor, item) {
  for (const effect of featureEffects(actor, item)) {
    if (!effect.active || (effect.getFlag(MODULE_ID, ICON_OWNER) === item.id
        && effect.showIcon === CONST.ACTIVE_EFFECT_SHOW_ICON.ALWAYS)) continue;
    await effect.update({
      showIcon: CONST.ACTIVE_EFFECT_SHOW_ICON.ALWAYS,
      [`flags.${MODULE_ID}.${ICON_OWNER}`]: item.id
    }, syncOption);
  }
}

async function hideIcons(actor, itemId) {
  const item = actor.items.get(itemId);
  const effects = [...actor.effects, ...(item?.effects ?? [])];
  for (const effect of effects) {
    if (effect.getFlag(MODULE_ID, ICON_OWNER) !== itemId) continue;
    await effect.update({
      showIcon: CONST.ACTIVE_EFFECT_SHOW_ICON.NEVER,
      [`flags.${MODULE_ID}.-=${ICON_OWNER}`]: null
    }, syncOption);
  }
}

export function equipSkill(actor, item) {
  return queue(actor, async () => {
    if (!actor.isOwner) throw new Error(game.i18n.localize("THR.Equipped.NoPermission"));
    if (item?.type !== "feat" || item.parent !== actor || actor.items.get(item.id) !== item) {
      throw new Error(game.i18n.localize("THR.Equipped.InvalidItem"));
    }
    if (markerFor(actor, item.id)) {
      await showActiveIcons(actor, item);
      return;
    }
    if (actor.effects.filter((effect) => effect.getFlag(MODULE_ID, MARKER)).length >= LIMIT) {
      throw new Error(game.i18n.localize("THR.Equipped.Full"));
    }
    const created = await actor.createEmbeddedDocuments("ActiveEffect", [{
      name: item.name,
      img: item.img,
      origin: item.uuid,
      showIcon: CONST.ACTIVE_EFFECT_SHOW_ICON.ALWAYS,
      flags: { [MODULE_ID]: { [MARKER]: item.id } }
    }], syncOption);
    if (!created?.length) throw new Error(game.i18n.localize("THR.Equipped.CreateFailed"));
    await showActiveIcons(actor, item);
  });
}

export function unequipSkill(actor, itemId) {
  return queue(actor, async () => {
    if (!actor.isOwner) throw new Error(game.i18n.localize("THR.Equipped.NoPermission"));
    await hideIcons(actor, itemId);
    const marker = markerFor(actor, itemId);
    if (marker) await marker.delete(syncOption);
  });
}

function actorAndItem(effect) {
  const parent = effect.parent;
  const actor = parent?.documentName === "Actor" ? parent : parent?.parent;
  if (!SUPPORTED_ACTOR_TYPES.includes(actor?.type)) return {};
  const item = parent?.documentName === "Item" ? parent
    : actor.items.find((candidate) =>
      effect.origin === candidate.uuid || effect.origin?.startsWith(`${candidate.uuid}.`));
  return { actor, item };
}

function synchronizeEffect(effect, options, userId) {
  if (options?.thrEquippedSkillSync || userId !== game.user.id) return;
  const { actor, item } = actorAndItem(effect);
  if (!actor?.isOwner || !item || !markerFor(actor, item.id)) return;
  queue(actor, () => showActiveIcons(actor, item)).catch(report);
}

function refresh(sheet) {
  return sheet.render({ parts: ["features"] });
}

async function renderSection(sheet, html) {
  const actor = sheet.actor;
  if (!SUPPORTED_ACTOR_TYPES.includes(actor?.type)) return;
  const root = html.querySelector('[data-application-part="features"]');
  if (!root || root.querySelector(".thr-equipped-skills")) return;
  const skills = actor.effects
    .map((effect) => actor.items.get(effect.getFlag(MODULE_ID, MARKER)))
    .filter((item) => item?.type === "feat");
  const content = await foundry.applications.handlebars.renderTemplate(
    `modules/${MODULE_ID}/templates/equipped-skills.hbs`,
    { skills, editable: actor.isOwner, count: skills.length, limit: LIMIT }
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
      await equipSkill(actor, item);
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
  Hooks.on("createActiveEffect", synchronizeEffect);
  Hooks.on("updateActiveEffect", (effect, _changes, options, userId) => {
    synchronizeEffect(effect, options, userId);
  });
  Hooks.on("deleteActiveEffect", (effect, options, userId) => {
    const itemId = effect.getFlag(MODULE_ID, MARKER);
    const actor = effect.parent;
    if (!itemId || options?.thrEquippedSkillSync || userId !== game.user.id
        || actor?.documentName !== "Actor" || !actor.isOwner) return;
    queue(actor, () => hideIcons(actor, itemId)).catch(report);
  });
  Hooks.on("updateItem", (item, changes, options, userId) => {
    const actor = item.parent;
    if (options?.thrEquippedSkillSync || userId !== game.user.id
        || !actor?.isOwner || !markerFor(actor, item.id)) return;
    queue(actor, async () => {
      const marker = markerFor(actor, item.id);
      if (!marker) return;
      if ("name" in changes || "img" in changes) {
        await marker.update({ name: item.name, img: item.img }, syncOption);
      }
      await showActiveIcons(actor, item);
    }).catch(report);
  });
  Hooks.on("deleteItem", (item, options, userId) => {
    const actor = item.parent;
    if (options?.thrEquippedSkillSync || userId !== game.user.id
        || !actor?.isOwner || !markerFor(actor, item.id)) return;
    unequipSkill(actor, item.id).catch(report);
  });
}
