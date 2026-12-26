/**
 * PF1 Bleed Effects – the button on a card that ends an effect, and puts it back.
 *
 * Nothing here ends an effect for good: the card keeps what it removed, so a hero point, a missed
 * rule or a GM ruling can still change the outcome. The same button then ends it again.
 *
 * The message flag holds the whole state:
 * `{ kind, actorUuid, ids, removed, ended, open, closed }`, where `open` is the card's content while
 * the effect runs and `closed` its content once ended, when the kind's own wording doesn't fit. The active GM does the work, since a player can't rewrite a GM's card.
 */

import { MODULE_ID, SOCKET, resolveActor, isActiveGM } from "./dot-common.mjs";

const FLAG = "cardToggle";

/**
 * @typedef {object} ToggleKind
 * @property {(actor:Actor, ids:string[]) => Promise<object[]>} end - Removes the entries still
 *   there and returns them.
 * @property {(actor:Actor, removed:object[]) => Promise<void>} restore
 * @property {(actor:Actor, removed:object[]) => string} closed - Card content once ended, without
 *   the button.
 */

/** @type {Map<string, ToggleKind>} */
const kinds = new Map();

/** Cards the active GM is working on, so two clicks can't cross. @type {Set<string>} */
const busy = new Set();

/**
 * @param {string} kind
 * @param {ToggleKind} handlers
 */
export function registerCardToggle(kind, handlers) {
  kinds.set(kind, handlers);
}

/**
 * @param {string} label
 * @param {string} icon - Font Awesome class.
 * @returns {string}
 */
export function toggleButton(label, icon) {
  return `<button type="button" class="pf1-dot-toggle"><i class="fa-solid ${icon}"></i> ${label}</button>`;
}

/**
 * Card content for an ended effect: what happened, with Undo when there is something to restore.
 *
 * @param {string} kind
 * @param {Actor} actor
 * @param {object[]} removed
 * @param {string} [closed] - This card's own wording.
 * @returns {string}
 */
export function closedContent(kind, actor, removed, closed) {
  const undo = removed.length ? toggleButton(game.i18n.localize("BLD.Card.Undo"), "fa-rotate-left") : "";
  return (removed.length && closed ? closed : kinds.get(kind).closed(actor, removed)) + undo;
}

/**
 * The flags for a new card.
 *
 * @param {{kind:string, actor:Actor, ids:string[], open:string, closed?:string, removed?:object[]}} data - `removed`
 *   is given when the effect has already ended.
 * @returns {object}
 */
export function toggleFlags({ kind, actor, ids, open, closed = "", removed }) {
  return { [MODULE_ID]: { [FLAG]: { kind, actorUuid: actor.uuid, ids, open, closed, removed: removed ?? [], ended: !!removed } } };
}

/**
 * End the card's effect or put it back, and rewrite the card to match.
 *
 * @param {ChatMessage} message
 * @param {boolean} ended - The state asked for. A card already in it is left alone.
 */
export async function setEnded(message, ended) {
  if (!isActiveGM()) return;
  const data = message?.getFlag(MODULE_ID, FLAG);
  const handlers = kinds.get(data?.kind);
  if (!handlers || data.ended === ended || busy.has(message.id)) return;

  const actor = resolveActor(data.actorUuid);
  if (!actor) return;

  busy.add(message.id);
  try {
    let removed = [];
    if (ended) removed = await handlers.end(actor, data.ids);
    else await handlers.restore(actor, data.removed);

    await message.update({
      content: ended ? closedContent(data.kind, actor, removed, data.closed) : data.open,
      [`flags.${MODULE_ID}.${FLAG}.removed`]: removed,
      [`flags.${MODULE_ID}.${FLAG}.ended`]: ended,
    });
  } finally {
    busy.delete(message.id);
  }
}

/**
 * @param {MouseEvent} event
 */
function onClick(event) {
  const button = event.target.closest?.("button.pf1-dot-toggle");
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();

  const message = game.messages.get(button.closest("[data-message-id]")?.dataset.messageId);
  const data = message?.getFlag(MODULE_ID, FLAG);
  if (!data) return;

  const actor = resolveActor(data.actorUuid);
  if (!actor?.isOwner) {
    ui.notifications.warn(game.i18n.format("BLD.Card.NoControl", { name: actor?.name ?? "" }));
    return;
  }
  if (!game.users.activeGM) {
    ui.notifications.warn(game.i18n.localize("BLD.Card.NoGM"));
    return;
  }

  // The card redraws with a fresh button once the GM has rewritten it.
  button.disabled = true;
  if (isActiveGM()) {
    setEnded(message, !data.ended).catch((err) => {
      button.disabled = false;
      console.error(`${MODULE_ID} | Failed to change the effect from its card`, err);
    });
  } else game.socket.emit(SOCKET, { action: "cardToggle", messageId: message.id, ended: !data.ended });
}

Hooks.once("ready", () => {
  game.socket.on(SOCKET, (data) => {
    if (data?.action === "cardToggle") setEnded(game.messages.get(data.messageId), data.ended);
  });
  document.body.addEventListener("click", onClick);
});
