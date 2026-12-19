import { MODULE_ID, RANKS, TALENTS } from "./config.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export const REWARD_SETTING = "rankRewards";
export const MAX_REWARD_CHOICES = 8;

export class RewardSettings extends HandlebarsApplicationMixin(ApplicationV2) {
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
    return {
      choiceNumbers: Array.from({ length: MAX_REWARD_CHOICES }, (_, index) => index + 1),
      talents: TALENTS.map((talent, index) => ({
        ...talent,
        selected: index === 0,
        ranks: RANKS.map((rank) => ({
          ...rank,
          choices: Array.from({ length: MAX_REWARD_CHOICES }, (_, choice) => ({
            value: rewards[talent.id]?.[`r${rank.index}`]?.[choice] ?? "",
            choice: choice + 1
          }))
        }))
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
  }

  static async save() {
    const rewards = {};
    for (const talent of TALENTS) {
      rewards[talent.id] = {};
      for (const rank of RANKS) rewards[talent.id][`r${rank.index}`] = [];
    }

    for (const input of this.element.querySelectorAll("[data-reward-input]")) {
      const uuid = input.value.trim();
      if (uuid) rewards[input.dataset.talent][input.dataset.rank].push(uuid);
    }

    const resolved = new Map();
    for (const talent of TALENTS) {
      for (const rank of RANKS) {
        const choices = rewards[talent.id][`r${rank.index}`];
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
