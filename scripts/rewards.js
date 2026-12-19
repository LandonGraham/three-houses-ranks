import { MODULE_ID, RANKS, TALENTS, SUPPORTED_ACTOR_TYPES } from "./config.js";
import { normalizeTalent, rankIndex } from "./progression.js";
import { REWARD_SETTING } from "./reward-settings.js";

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
    if (isClaimed(actor, talentId, rankKey)
        && !actor.items.some((item) => grantMarker(item, talentId, rankKey))) {
      updates[`flags.${MODULE_ID}.rewardClaims.${talentId}.-=${rankKey}`] = null;
    }
  }
  return updates;
}

function currentRankIndex(actor, talentId) {
  return rankIndex(normalizeTalent(actor.getFlag(MODULE_ID, `talents.${talentId}`) ?? {}).rank);
}

async function chooseReward(actor, talent, rank, choices) {
  const content = await foundry.applications.handlebars.renderTemplate(
    `modules/${MODULE_ID}/templates/reward-choice.hbs`,
    { actor: actor.name, talent: talent.name, rank: rank.label, items: choices }
  );
  return foundry.applications.api.DialogV2.wait({
    window: { title: game.i18n.localize("THR.Rewards.ChooseTitle") },
    content,
    modal: true,
    rejectClose: false,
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

      // Recover if item creation succeeded but recording the claim failed.
      const existing = actor.items.find((item) => grantMarker(item, talent.id, rankKey));
      if (existing) {
        await actor.setFlag(MODULE_ID, `rewardClaims.${talent.id}.${rankKey}`, existing.getFlag(MODULE_ID, "rankReward").uuid);
        continue;
      }

      const choices = game.settings.get(MODULE_ID, REWARD_SETTING)[talent.id]?.[rankKey] ?? [];
      if (!choices.length) continue;
      if (startingOnly && choices.length > 1) continue;

      const items = [];
      for (const uuid of choices) {
        const item = await fromUuid(uuid);
        if (item?.documentName !== "Item" || item.parent?.documentName === "Actor"
            || !item.testUserPermission(game.user, "OBSERVER")) {
          throw new Error(game.i18n.format("THR.Rewards.InvalidItem", { uuid }));
        }
        items.push(item);
      }

      const options = items.map((item, index) => ({ uuid: choices[index], name: item.name, type: item.type }));
      const uuid = items.length === 1 ? choices[0] : await chooseReward(actor, talent, rank, options);
      if (!uuid) return false;
      if (rank.index > currentRankIndex(actor, talent.id) || isClaimed(actor, talent.id, rankKey)) return false;
      const currentChoices = game.settings.get(MODULE_ID, REWARD_SETTING)[talent.id]?.[rankKey] ?? [];
      if (!currentChoices.includes(uuid)) {
        throw new Error(game.i18n.localize("THR.Rewards.ChoicesChanged"));
      }

      const source = items[choices.indexOf(uuid)];
      if (!source) throw new Error(game.i18n.format("THR.Rewards.InvalidItem", { uuid }));
      const data = source.toObject();
      delete data._id;
      delete data.folder;
      data.flags ??= {};
      data.flags[MODULE_ID] ??= {};
      data.flags[MODULE_ID].rankReward = { talent: talent.id, rank: rankKey, uuid };
      const created = await actor.createEmbeddedDocuments("Item", [data]);
      if (!created?.length) throw new Error(game.i18n.format("THR.Rewards.CreateFailed", { uuid }));
      await actor.setFlag(MODULE_ID, `rewardClaims.${talent.id}.${rankKey}`, uuid);
    }
  }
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
