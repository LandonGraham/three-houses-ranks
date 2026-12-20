import { MODULE_ID, RANKS, TALENTS, SUPPORTED_ACTOR_TYPES } from "./config.js";
import { normalizeTalent, rankIndex } from "./progression.js";
import { REWARD_SETTING } from "./reward-settings.js";
import { rewardGroups } from "./reward-groups.js";

const processing = new WeakMap();

function isClaimed(actor, talentId, rankKey) {
  return Boolean(actor.getFlag(MODULE_ID, `rewardClaims.${talentId}.${rankKey}`));
}

function grantMarker(item, talentId, rankKey) {
  const marker = item.getFlag(MODULE_ID, "rankReward");
  return marker?.talent === talentId && marker?.rank === rankKey;
}

export function rewardClaimResetUpdates(actor, talentId, oldRank, newRank) {
  const updates = {};
  const oldIndex = rankIndex(oldRank);
  const newIndex = rankIndex(newRank);
  for (const rank of RANKS) {
    if (rank.index <= oldIndex || rank.index > newIndex) continue;
    const rankKey = `r${rank.index}`;
    const claim = actor.getFlag(MODULE_ID, `rewardClaims.${talentId}.${rankKey}`);
    const existing = actor.items.filter((item) => grantMarker(item, talentId, rankKey));
    const uuids = typeof claim === "string" ? [claim] : claim?.uuids;
    const missing = uuids?.filter((uuid) =>
      !existing.some((item) => item.getFlag(MODULE_ID, "rankReward").uuid === uuid)
    );
    if (claim && (!existing.length || (missing?.length && uuids.length > 1))) {
      updates[`flags.${MODULE_ID}.rewardClaims.${talentId}.-=${rankKey}`] = null;
      if (existing.length && uuids.length > 1) {
        updates[`flags.${MODULE_ID}.rewardPending.${talentId}.${rankKey}`] = { uuids };
      } else {
        updates[`flags.${MODULE_ID}.rewardPending.${talentId}.-=${rankKey}`] = null;
      }
    }
  }
  return updates;
}

function currentRankIndex(actor, talentId) {
  return rankIndex(normalizeTalent(actor.getFlag(MODULE_ID, `talents.${talentId}`) ?? {}).rank);
}

async function chooseReward(actor, talent, rank, choices, itemsByUuid) {
  const content = await foundry.applications.handlebars.renderTemplate(
    `modules/${MODULE_ID}/templates/reward-choice.hbs`,
    { actor: actor.name, talent: talent.name, rank: rank.label, items: choices }
  );
  return foundry.applications.api.DialogV2.wait({
    window: { title: game.i18n.localize("THR.Rewards.ChooseTitle") },
    content,
    modal: false,
    rejectClose: false,
    render: (_event, dialog) => {
      const root = dialog.element;
      const select = root.querySelector('select[name="reward"]');
      const update = () => {
        for (const group of root.querySelectorAll("[data-preview-group]")) {
          group.hidden = group.dataset.previewGroup !== select.value;
        }
      };
      select.addEventListener("change", update);
      root.addEventListener("click", (event) => {
        const button = event.target.closest("[data-reward-preview]");
        if (!button) return;
        const item = itemsByUuid.get(button.dataset.rewardPreview);
        if (item) item.sheet.render(true);
      });
      update();
    },
    buttons: [
      {
        action: "choose",
        label: game.i18n.localize("THR.Rewards.Choose"),
        default: true,
        callback: (_event, button) => button.form.elements.reward.value
      },
      { action: "later", label: game.i18n.localize("THR.Rewards.Later"), callback: () => null }
    ]
  });
}

async function processActorRewards(actor, startingOnly) {
  for (const talent of TALENTS) {
    for (const rank of RANKS) {
      if (startingOnly && rank.index > 0) break;
      if (rank.index > currentRankIndex(actor, talent.id)) break;
      const rankKey = `r${rank.index}`;
      if (isClaimed(actor, talent.id, rankKey)) continue;

      const existing = actor.items.find((item) => grantMarker(item, talent.id, rankKey));

      const pending = actor.getFlag(MODULE_ID, `rewardPending.${talent.id}.${rankKey}`);
      const choices = rewardGroups(game.settings.get(MODULE_ID, REWARD_SETTING)[talent.id]?.[rankKey] ?? []);
      if (pending?.uuids?.length) {
        if (!await grantRewardGroup(actor, talent, rank, pending.uuids)) return false;
        continue;
      }

      // Older versions could create one item before recording its claim.
      if (existing) {
        await actor.setFlag(MODULE_ID, `rewardClaims.${talent.id}.${rankKey}`, existing.getFlag(MODULE_ID, "rankReward").uuid);
        continue;
      }
      if (!choices.length) continue;
      if (startingOnly && choices.length > 1) continue;

      const items = new Map();
      for (const group of choices) {
        for (const uuid of group) items.set(uuid, await resolveItem(uuid));
      }

      const options = choices.map((group) => {
        const members = group.map((uuid) => ({ uuid, name: items.get(uuid).name, type: items.get(uuid).type }));
        return { uuid: group[0], name: members.map((item) => item.name).join(" + "), type: members[0].type, members };
      });
      const uuid = choices.length === 1 ? choices[0][0] : await chooseReward(actor, talent, rank, options, items);
      if (!uuid) return false;
      if (rank.index > currentRankIndex(actor, talent.id) || isClaimed(actor, talent.id, rankKey)) return false;
      const group = choices.find((choice) => choice[0] === uuid);
      const currentChoices = rewardGroups(game.settings.get(MODULE_ID, REWARD_SETTING)[talent.id]?.[rankKey] ?? []);
      if (!group || !currentChoices.some((choice) => JSON.stringify(choice) === JSON.stringify(group))) {
        throw new Error(game.i18n.localize("THR.Rewards.ChoicesChanged"));
      }
      await actor.setFlag(MODULE_ID, `rewardPending.${talent.id}.${rankKey}`, { uuids: group });
      if (!await grantRewardGroup(actor, talent, rank, group)) return false;
    }
  }
  return true;
}

async function resolveItem(uuid) {
  const item = await fromUuid(uuid);
  if (item?.documentName !== "Item" || item.parent?.documentName === "Actor"
      || !item.testUserPermission(game.user, "OBSERVER")) {
    throw new Error(game.i18n.format("THR.Rewards.InvalidItem", { uuid }));
  }
  return item;
}

async function grantRewardGroup(actor, talent, rank, uuids) {
  const rankKey = `r${rank.index}`;
  const added = [];
  try {
    for (const uuid of uuids) {
      if (actor.items.some((item) => grantMarker(item, talent.id, rankKey)
        && item.getFlag(MODULE_ID, "rankReward").uuid === uuid)) continue;
      const source = await resolveItem(uuid);
      if (rank.index > currentRankIndex(actor, talent.id)) return false;
      const data = source.toObject();
      delete data._id;
      delete data.folder;
      data.flags ??= {};
      data.flags[MODULE_ID] ??= {};
      data.flags[MODULE_ID].rankReward = { talent: talent.id, rank: rankKey, uuid };
      const created = await actor.createEmbeddedDocuments("Item", [data]);
      if (!created?.length) throw new Error(game.i18n.format("THR.Rewards.CreateFailed", { uuid }));
      added.push(source.name);
    }
  } finally {
    if (added.length) {
      ui.notifications.info(game.i18n.format("THR.Rewards.Granted", {
        actor: actor.name, talent: talent.name, rank: rank.label, items: added.join(", ")
      }));
    }
  }
  await actor.setFlag(MODULE_ID, `rewardClaims.${talent.id}.${rankKey}`,
    uuids.length === 1 ? uuids[0] : { uuids });
  await actor.unsetFlag(MODULE_ID, `rewardPending.${talent.id}.${rankKey}`);
  return true;
}

export function claimRewards(actor, { startingOnly = false } = {}) {
  if (!actor.isOwner || !SUPPORTED_ACTOR_TYPES.includes(actor.type)) return Promise.resolve();
  const active = processing.get(actor);
  if (active) {
    if (!startingOnly) active.rerun = true;
    return active.task;
  }
  const state = { rerun: false, task: null };
  const task = (async () => {
    let onlyStarting = startingOnly;
    do {
      state.rerun = false;
      if (!await processActorRewards(actor, onlyStarting)) return;
      onlyStarting = false;
    } while (state.rerun);
  })().catch((error) => {
    console.error(`${MODULE_ID} | Could not grant rank reward`, error);
    ui.notifications.error(game.i18n.format("THR.Rewards.Error", { error: error.message }));
  }).finally(() => processing.delete(actor));
  state.task = task;
  processing.set(actor, state);
  return task;
}
