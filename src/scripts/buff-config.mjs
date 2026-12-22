/**
 * PF1 Bleed Effects — buff configuration.
 *
 * A PF1 buff can list conditions under its Conditions field; while the buff is active they are
 * supplied to the actor, and switching the buff off takes them away again. That already handles
 * the whole on/off lifetime of a bleed or a burn — the only thing missing is *how much* it deals.
 *
 * This adds that field, and only that field, to the buff sheet: a row appears beneath Conditions
 * for each of `bleed` and `burning` that the buff actually lists. Leaving it empty is meaningful —
 * that is the vanilla behaviour of an inert condition marker.
 *
 * The values are item flags. The engines read them off the buff when they tick.
 */

import { MODULE_ID, deepBleedEnabled } from "./dot-common.mjs";
import { BUFF_FLAG as BLEED_FLAG } from "./bleed.mjs";
import { BUFF_FLAG as BURNING_FLAG } from "./burning.mjs";
import { bindFields } from "../common/sheet/field-bind.mjs";
import { registerSheetSection } from "../common/sheet/inject.mjs";

const MARKER_CLASS = "pf1-bleed-buff-config";
const BLEED_ROWS = "pf1-bleed-buff-bleed";
const BURNING_ROWS = "pf1-bleed-buff-burning";

/**
 * Escape a value for safe interpolation into an attribute.
 *
 * @param {string} value
 * @returns {string}
 */
function attr(value) {
  return foundry.utils.escapeHTML(String(value ?? ""));
}

/**
 * Build the `<option>` list for the bleed kind select, grouped by damage vs. drain so thirteen
 * choices read as three short lists.
 *
 * @param {string} selected - Canonical kind, e.g. "hp" or "con.damage".
 * @returns {string}
 */
function kindOptions(selected) {
  const option = (value, label) =>
    `<option value="${attr(value)}"${value === selected ? " selected" : ""}>${label}</option>`;

  const damage = [];
  const drain = [];
  for (const [key, label] of Object.entries(pf1.config.abilities)) {
    damage.push(option(`${key}.damage`, label));
    drain.push(option(`${key}.drain`, label));
  }

  return [
    option("hp", game.i18n.localize("BLD.Prompt.HitPoints")),
    `<optgroup label="${attr(game.i18n.localize("BLD.Kind.Damage"))}">${damage.join("")}</optgroup>`,
    `<optgroup label="${attr(game.i18n.localize("BLD.Kind.Drain"))}">${drain.join("")}</optgroup>`,
  ].join("");
}

/**
 * The bleed configuration rows: amount and type, how long it lasts, and — for a bleed that
 * outlives its buff — the optional deep-wound threshold and healing block.
 *
 * The deep fields are rendered only for the "persists" mode and only while the homebrew rule is
 * live, because they mean nothing otherwise: a bleed that ends with its buff has nothing for
 * dedicated healing to close, and a threshold with no allocation dialog behind it would be an
 * unclearable wound.
 *
 * @param {Item} item
 * @returns {string}
 */
function bleedRow(item) {
  const config = item.getFlag(MODULE_ID, BLEED_FLAG) ?? {};
  const persists = config.mode === "persist";

  const rows = [
    `
    <div class="form-group ${MARKER_CLASS}">
      <label>${game.i18n.localize("BLD.Buff.BleedLabel")}</label>
      <div class="form-fields">
        <input type="text" data-field="formula"
               placeholder="${attr(game.i18n.localize("BLD.Buff.FormulaPlaceholder"))}" />
        <select data-field="kind">${kindOptions(config.kind || "hp")}</select>
      </div>
      <p class="hint">${game.i18n.localize("BLD.Buff.BleedHint")}</p>
    </div>`,
    `
    <div class="form-group ${MARKER_CLASS}">
      <label>${game.i18n.localize("BLD.Buff.ModeLabel")}</label>
      <div class="form-fields">
        <select data-field="mode">
          <option value="active">${game.i18n.localize("BLD.Buff.ModeActive")}</option>
          <option value="persist">${game.i18n.localize("BLD.Buff.ModePersist")}</option>
        </select>
      </div>
      <p class="hint">${game.i18n.localize(persists ? "BLD.Buff.ModePersistHint" : "BLD.Buff.ModeActiveHint")}</p>
    </div>`,
  ];

  if (persists && deepBleedEnabled()) {
    rows.push(`
    <div class="form-group ${MARKER_CLASS}">
      <label>${game.i18n.localize("BLD.Prompt.DeepLabel")}</label>
      <div class="form-fields">
        <input type="number" data-field="deep" min="0" step="1" />
        <label class="checkbox">
          <input type="checkbox" data-field="blocks" />
          ${game.i18n.localize("BLD.Buff.BlocksLabel")}
        </label>
      </div>
      <p class="hint">${game.i18n.localize("BLD.Prompt.DeepNote")}</p>
    </div>`);
  }

  return `<div class="${BLEED_ROWS}">${rows.join("")}</div>`;
}

/**
 * The burning configuration row.
 *
 * @returns {string}
 */
function burningRow() {
  return `
    <div class="${BURNING_ROWS}">
      <div class="form-group ${MARKER_CLASS}">
        <label>${game.i18n.localize("BLD.Buff.BurningLabel")}</label>
        <div class="form-fields">
          <input type="text" data-field="formula" placeholder="1d6" />
        </div>
        <p class="hint">${game.i18n.localize("BLD.Buff.BurningHint")}</p>
      </div>
    </div>`;
}

/** The rows directly beneath the Conditions field they belong to, or null when it lists neither. */
function buildRows(item) {
  const conditions = item.system.conditions;
  const rows = [];
  if (conditions?.has("bleed")) rows.push(bleedRow(item));
  if (conditions?.has("burning")) rows.push(burningRow());
  return rows.length ? `<div class="pf1-bleed-buff-rows">${rows.join("")}</div>` : null;
}

function activate(app, section) {
  const item = app.document;
  const bleed = section.querySelector(`.${BLEED_ROWS}`);
  if (bleed) {
    const config = item.getFlag(MODULE_ID, BLEED_FLAG) ?? {};
    bindFields(bleed, {
      doc: item,
      base: `flags.${MODULE_ID}.${BLEED_FLAG}`,
      values: {
        formula: config.formula ?? "",
        kind: config.kind || "hp",
        mode: config.mode === "persist" ? "persist" : "active",
        deep: Math.max(0, Math.floor(Number(config.deep) || 0)),
        blocks: !!config.blocks,
      },
      fields: {
        formula: { type: "text" },
        kind: { type: "text" },
        // Decides the hint and whether the deep wound row exists.
        mode: { type: "text", onChange: () => SECTION.refresh(app) },
        deep: { type: "number" },
        blocks: { type: "checkbox" },
      },
    });
  }

  const burning = section.querySelector(`.${BURNING_ROWS}`);
  if (burning) {
    bindFields(burning, {
      doc: item,
      base: `flags.${MODULE_ID}.${BURNING_FLAG}`,
      values: { formula: item.getFlag(MODULE_ID, BURNING_FLAG)?.formula ?? "" },
      fields: { formula: { type: "text" } },
    });
  }
}

const SECTION = registerSheetSection({
  id: `${MODULE_ID}.buff`,
  host: "item",
  part: "details",
  anchor: ".form-group.conditions",
  required: true,
  when: (app) => app.document.type === "buff",
  render: (app) => buildRows(app.document),
  activate,
});
