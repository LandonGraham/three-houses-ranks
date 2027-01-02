// create-item-option.js
// ---------------------------------------------------------------------------
// Adds "Earnable Skill" to the system's "Create Item" dialog. It is not a real
// Item type, so the new option creates a Feature with its type already set.
// ---------------------------------------------------------------------------

import { EARNABLE_SKILL_TYPE } from "./config.js";

const listening = new WeakSet();

export function addEarnableSkillOption(app, element) {
  if (app.options?.documentType?.documentName !== "Item") return;
  if (element.querySelector("[data-thr-earnable]")) return;
  const featureRadio = element.querySelector('input[type="radio"][name="type"][value="feat"]');
  const featureRow = featureRadio?.closest("li");
  if (!featureRow) return;

  const label = game.i18n.localize("THR.FeatureType.EarnableSkill");
  const row = featureRow.cloneNode(true);
  row.removeAttribute("data-tooltip");
  row.querySelector("span").textContent = label;
  const radio = row.querySelector("input");
  // Must be cleared before insertion, or it would steal Feature's selection.
  radio.checked = false;
  radio.removeAttribute("checked");
  radio.setAttribute("data-thr-earnable", "");

  const list = featureRow.parentElement;
  const next = [...list.children].find(
    (other) => other.querySelector("span").textContent.trim().localeCompare(label, game.i18n.lang) > 0
  );
  list.insertBefore(row, next ?? null);

  // Disabled inputs are not submitted, so only this option sets the subtype.
  const subtype = element.ownerDocument.createElement("input");
  subtype.type = "hidden";
  subtype.name = "system.type.value";
  subtype.value = EARNABLE_SKILL_TYPE;
  subtype.disabled = true;
  list.after(subtype);

  if (listening.has(element)) return;
  listening.add(element);

  element.addEventListener("change", (event) => {
    if (event.target.name !== "type") return;
    const selected = event.target.hasAttribute("data-thr-earnable");
    element.querySelector('input[name="system.type.value"]').disabled = !selected;
    if (selected) element.querySelector('input[name="name"]').placeholder = label;
  });

  // Capture phase: fill in the default name before the dialog reads the form.
  element.addEventListener("submit", () => {
    const name = element.querySelector('input[name="name"]');
    if (element.querySelector("[data-thr-earnable]")?.checked && !name.value.trim()) name.value = label;
  }, true);
}

export function registerCreateItemOption() {
  Hooks.on("renderCreateDocumentDialog", addEarnableSkillOption);
}
