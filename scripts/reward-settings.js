import { MODULE_ID, RANKS, TALENTS } from "./config.js";
import { rewardSlots } from "./reward-groups.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const pendingDrops = new WeakMap();
const DEFAULT_ITEM_ICON = "icons/svg/item-bag.svg";

function isRewardItem(item) {
  return item?.documentName === "Item" && item.parent?.documentName !== "Actor";
}

function displayReward(slot, item, hasValue) {
  const image = slot.querySelector("[data-reward-image]");
  const name = slot.querySelector("[data-reward-name]");
  image.hidden = !item;
  if (item) image.src = item.img || DEFAULT_ITEM_ICON;
  name.textContent = item?.name ?? game.i18n.localize(
    hasValue ? "THR.Rewards.Unavailable" : "THR.Rewards.EmptySlot"
  );
}

async function resolveReward(uuid) {
  try {
    const item = await fromUuid(uuid);
    return isRewardItem(item) ? item : null;
  } catch (error) {
    console.error(`${MODULE_ID} | Unable to resolve reward ${uuid}`, error);
    return null;
  }
}

export const REWARD_SETTING = "rankRewards";
export const MAX_REWARD_CHOICES = 8;

export class RewardSettings extends HandlebarsApplicationMixin(ApplicationV2) {
  _pendingRewardDrops = new Set();

  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-reward-settings`,
    classes: [MODULE_ID, "thr-reward-settings"],
    position: { width: 1000, height: "auto" },
    window: { title: "THR.Rewards.SettingsTitle", icon: "fa-solid fa-gift" },
    actions: { save: RewardSettings.save }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/reward-settings.hbs` }
  };

  async _prepareContext() {
    const rewards = game.settings.get(MODULE_ID, REWARD_SETTING);
    const uuids = new Set();
    for (const talent of TALENTS) {
      for (const rank of RANKS) {
        for (const { uuid } of rewardSlots(rewards[talent.id]?.[`r${rank.index}`] ?? [])) {
          if (uuid) uuids.add(uuid);
        }
      }
    }
    const items = new Map(await Promise.all(
      [...uuids].map(async (uuid) => [uuid, await resolveReward(uuid)])
    ));
    return {
      choiceNumbers: Array.from({ length: MAX_REWARD_CHOICES }, (_, index) => index + 1),
      talents: TALENTS.map((talent, index) => ({
        ...talent,
        selected: index === 0,
        ranks: RANKS.map((rank) => {
          const slots = rewardSlots(rewards[talent.id]?.[`r${rank.index}`] ?? []);
          return {
            ...rank,
            choices: Array.from({ length: MAX_REWARD_CHOICES }, (_, choice) => {
              const value = slots[choice]?.uuid ?? "";
              const item = items.get(value);
              return {
                value,
                choice: choice + 1,
                linked: slots[choice]?.linked ?? false,
                canLink: choice < MAX_REWARD_CHOICES - 1,
                name: item?.name ?? game.i18n.localize(
                  value ? "THR.Rewards.Unavailable" : "THR.Rewards.EmptySlot"
                ),
                img: item ? item.img || DEFAULT_ITEM_ICON : null
              };
            })
          };
        })
      }))
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    this.element.querySelector("[data-talent-select]").addEventListener("change", (event) => {
      for (const section of this.element.querySelectorAll("[data-talent-section]")) {
        section.hidden = section.dataset.talentSection !== event.target.value;
      }
    });
    const root = this.element.querySelector(".thr-rewards-config");
    if (!root.dataset.thrDropBound) {
      root.dataset.thrDropBound = "true";
      root.addEventListener("dragover", (event) => {
        if (!event.target.closest("[data-reward-slot]")) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
      });
      root.addEventListener("drop", (event) => {
        const pending = this._onRewardDrop(event).catch((error) => {
          console.error(`${MODULE_ID} | Unable to process dropped reward`, error);
          ui.notifications.warn(game.i18n.localize("THR.Rewards.InvalidDrop"));
        });
        this._pendingRewardDrops.add(pending);
        pending.then(() => this._pendingRewardDrops.delete(pending));
        return pending;
      });
      root.addEventListener("change", (event) => {
        const input = event.target.closest("[data-reward-input]");
        if (!input) return;
        const slot = input.closest("[data-reward-slot]");
        const uuid = input.value.trim();
        const token = {};
        pendingDrops.set(input, token);
        if (!uuid) {
          displayReward(slot, null, false);
          return;
        }
        resolveReward(uuid).then((item) => {
          if (pendingDrops.get(input) === token && input.value.trim() === uuid) {
            displayReward(slot, item, true);
          }
        });
      });
      root.addEventListener("click", (event) => {
        const button = event.target.closest("[data-reward-clear]");
        if (!button) return;
        const slot = button.closest("[data-reward-slot]");
        const input = slot.querySelector("[data-reward-input]");
        pendingDrops.delete(input);
        input.value = "";
        displayReward(slot, null, false);
      });
    }
  }

  async _onRewardDrop(event) {
    const slot = event.target.closest("[data-reward-slot]");
    if (!slot) return;
    event.preventDefault();
    event.stopPropagation();
    const input = slot.querySelector("[data-reward-input]");
    const originalValue = input.value;
    const token = {};
    pendingDrops.set(input, token);
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
    if (data?.type !== "Item" || typeof data.uuid !== "string" || !data.uuid) {
      ui.notifications.warn(game.i18n.localize("THR.Rewards.InvalidDrop"));
      return;
    }

    let item;
    try {
      item = await fromUuid(data.uuid);
    } catch (error) {
      console.error(`${MODULE_ID} | Unable to resolve dropped reward ${data.uuid}`, error);
    }
    if (!isRewardItem(item)) {
      ui.notifications.warn(game.i18n.localize("THR.Rewards.InvalidDrop"));
      return;
    }
    if (pendingDrops.get(input) === token && input.value === originalValue) {
      input.value = data.uuid;
      displayReward(slot, item, true);
    }
  }

  static async save() {
    await Promise.all(this._pendingRewardDrops ?? []);
    const rewards = {};
    for (const talent of TALENTS) {
      rewards[talent.id] = {};
      for (const rank of RANKS) rewards[talent.id][`r${rank.index}`] = [];
    }

    for (const input of this.element.querySelectorAll("[data-reward-input]")) {
      const uuid = input.value.trim();
      rewards[input.dataset.talent][input.dataset.rank].push(uuid);
    }

    for (const talent of TALENTS) {
      for (const rank of RANKS) {
        const rankKey = `r${rank.index}`;
        const slots = rewards[talent.id][rankKey];
        const links = Array.from(this.element.querySelectorAll(
          `[data-reward-link][data-talent="${talent.id}"][data-rank="${rankKey}"]`
        ), (input) => input.checked);
        const groups = [];
        for (let index = 0; index < slots.length; index++) {
          const uuid = slots[index];
          if (links[index] && (!uuid || !slots[index + 1])) {
            ui.notifications.error(game.i18n.format("THR.Rewards.InvalidLink", {
              talent: talent.name, rank: rank.label
            }));
            return;
          }
          if (!uuid) continue;
          if (index > 0 && links[index - 1]) {
            const previous = groups.pop();
            groups.push([...previous, uuid]);
          } else {
            groups.push([uuid]);
          }
        }
        rewards[talent.id][rankKey] = groups.map((group) => group.length === 1 ? group[0] : { choice: group });
      }
    }

    const resolved = new Map();
    for (const talent of TALENTS) {
      for (const rank of RANKS) {
        const choices = rewardSlots(rewards[talent.id][`r${rank.index}`]).map(({ uuid }) => uuid);
        if (new Set(choices).size !== choices.length) {
          ui.notifications.error(game.i18n.format("THR.Rewards.Duplicate", {
            talent: talent.name, rank: rank.label
          }));
          return;
        }
        for (const uuid of choices) {
          if (!resolved.has(uuid)) {
            try {
              resolved.set(uuid, await fromUuid(uuid));
            } catch (error) {
              console.error(`${MODULE_ID} | Unable to resolve reward ${uuid}`, error);
              resolved.set(uuid, null);
            }
          }
          const item = resolved.get(uuid);
          if (item?.documentName !== "Item" || item.parent?.documentName === "Actor") {
            ui.notifications.error(game.i18n.format("THR.Rewards.InvalidItem", { uuid }));
            return;
          }
        }
      }
    }

    try {
      await game.settings.set(MODULE_ID, REWARD_SETTING, rewards);
    } catch (error) {
      console.error(`${MODULE_ID} | Unable to save rank rewards`, error);
      ui.notifications.error(game.i18n.format("THR.Rewards.SaveError", { error: error.message }));
      return;
    }
    ui.notifications.info(game.i18n.localize("THR.Rewards.Saved"));
    await this.close();
  }
}
