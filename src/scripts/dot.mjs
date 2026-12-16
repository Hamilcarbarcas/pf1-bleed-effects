/**
 * PF1 Bleed Effects — generic damage over time.
 *
 * Any item can carry a list of damage-over-time instances (see `dot-config.mjs` for the sheet).
 * While the item is live on an actor, each instance rolls its formula at a chosen turn boundary and
 * applies the result to the *carrying* actor — as typed damage run through that actor's damage
 * reduction, energy resistance, hardness and immunities, or as healing.
 *
 * This is independent of bleed and burning. It shares only `dot-common.mjs`'s actor resolution and
 * active-GM test; a buff can carry both without either engine knowing about the other.
 *
 * Three things are worth understanding before changing anything here.
 *
 * **Reduction comes from the system, not from us.** `actor.applyDamage()` explicitly does no DR/ER
 * ("Does not handle ER/DR or anything else special") — it takes a flat `reduction` number. All of
 * that math lives inside PF1's `ApplyDamage` *dialog*. So we construct that Application and never
 * render it: its constructor runs `_prepareInstances` → `_evaluateAttack` → `_prepareTargets`, which
 * computes immunities, DR, energy resistance and hardness, and then `_getTargetDamageOptions()`
 * hands back exactly the options the dialog itself would have applied. See `reductionFor()`.
 *
 * **Other damage modules compose with this.** A module wrapping `ActorPF.prototype.applyDamage` or
 * `ApplyDamage.prototype._getTargetDamageOptions` sees our ticks go through both, with `reduction`
 * already set — the usual sign that DR/ER has been accounted for, so it applies its own extras
 * without reducing the tick a second time.
 *
 * **Dice animate because the message carries the rolls.** Attaching evaluated `DamageRoll`s to the
 * ChatMessage is the whole of the Dice So Nice integration: DSN animates any message with rolls, and
 * `DamageRoll`'s constructor already sets `options.appearance` from the damage type's registry entry,
 * so a `1d6` acid instance rolls a visibly acid d6. Foundry only substitutes its own roll markup when
 * the message content has no child elements, so our card renders instead of a dice tray.
 */

import { cleanTags, saveTagsFlag } from "../common/sheet/save-against.mjs";
import {
  MODULE_ID,
  SETTING_PRIVATE_CARDS,
  resolveActor,
  isActiveGM,
  groupTurnKind,
  cardWhisper,
} from "./dot-common.mjs";

/** Item flag holding the DoT configuration: `{ instances: { <id>: {...} } }`. */
export const DOT_FLAG = "dot";

/** Timing choices, in the order they're offered on the sheet. */
export const TIMINGS = /** @type {const} */ (["turnStart", "turnEnd", "initiative", "sourceTurnStart", "sourceTurnEnd"]);

/**
 * Timings that follow the turn of the creature that GAVE the effect, and the carrier's own timing
 * each falls back to when that creature isn't in the combat. DESIGN-DOT.md §Source timings
 */
const SOURCE_FALLBACK = Object.freeze({ sourceTurnStart: "turnStart", sourceTurnEnd: "turnEnd" });

/** Interval units, in the order they're offered on the sheet. */
export const UNITS = /** @type {const} */ (["round", "minute", "hour", "day"]);

/** Seconds per unit. The round is absent because it's `CONFIG.time.roundTime`, not a constant. */
const UNIT_SECONDS = { minute: 60, hour: 3600, day: 86400 };

/** Saving throws an instance can offer. Empty string = no save. */
export const SAVES = /** @type {const} */ (["fort", "ref", "will"]);

/** What a made save does to an instance's damage. */
export const SAVE_EFFECTS = /** @type {const} */ (["half", "negates"]);


/**
 * Per-combat cursor, so we can tell a forward turn change from a rewind and know who just finished.
 *
 * @type {Map<string, {round:number, turn:number, combatantId:string|null}>}
 */
const cursors = new Map();

/**
 * Per-combat once-per-round guard for initiative-timed instances. Reset when the round advances.
 *
 * @type {Map<string, {round:number, keys:Set<string>}>}
 */
const fired = new Map();

/* -------------------------------------------- *
 *  Model
 * -------------------------------------------- */

/**
 * Whether a set of damage types includes anything damage reduction can act on.
 *
 * DR is exclusively a physical-damage mechanic in PF1: `ApplyDamage._isReducedBy()` rejects any
 * instance that isn't physical *before* it looks at the reduction at all, so even DR/— leaves an
 * acid tick untouched. This is therefore the exact test for "are the bypass chips meaningful".
 *
 * @param {string[]} types
 * @returns {boolean}
 */
export function hasPhysicalType(types) {
  return (types ?? []).some((t) => pf1?.registry?.damageTypes?.get(t)?.isPhysical === true);
}

/**
 * Normalize one stored instance into the shape the rest of this module expects. Everything is
 * defensive: these are hand-editable flags, and a half-written entry should degrade rather than
 * throw during a combat tick.
 *
 * @param {string} id
 * @param {object} raw
 * @returns {object}
 */
function normalize(id, raw = {}) {
  const kind = raw.kind === "healing" ? "healing" : "damage";
  const timing = TIMINGS.includes(raw.timing) ? raw.timing : "turnEnd";
  const types = kind === "healing" ? [] : (Array.isArray(raw.types) ? raw.types.filter((t) => !!t) : []);

  // Bypass is dropped wherever it can't mean anything, which is also exactly when the sheet hides
  // the controls — so a chip can never be silently in effect with nowhere to see it. Dropped on
  // read rather than on write, so switching a type back to something physical restores the chips
  // the user had already picked instead of quietly discarding their work.
  const stored = kind === "healing" ? [] : (Array.isArray(raw.bypass) ? raw.bypass.filter((t) => !!t) : []);
  // A save posts a PF1 damage card, whose Apply buttons carry no material, so Counts As and
  // Ignores are dropped on read while one is set (DESIGN-DOT.md §Saves).
  const hasSave = kind !== "healing" && SAVES.includes(raw.save);
  const bypass = hasPhysicalType(types) && !hasSave ? stored : [];

  // Hardness is deliberately *not* gated on damage type. Unlike DR it reduces any non-untyped
  // instance, energy included, so an acid tick against a construct meets it and needs a way past.
  const ignoreHardness = kind === "healing" || hasSave ? false : raw.ignoreHardness === true;

  // An absent interval is one round, which is what every instance configured before intervals
  // existed was doing — so nothing stored changes behaviour by being read through this.
  const unit = UNITS.includes(raw.unit) ? raw.unit : "round";
  const every = String(raw.every ?? "").trim() || "1";

  // Healing never offers a save; the stored fields are dropped on read, like bypass.
  const save = hasSave ? raw.save : "";
  const saveDC = String(raw.saveDC ?? "").trim();
  const saveEffect = SAVE_EFFECTS.includes(raw.saveEffect) ? raw.saveEffect : "half";
  // Save Against (poison, fire, ...), ids from Roll Requests' save provider. DESIGN-DOT.md §Saves
  const saveTags = hasSave ? cleanTags(raw.saveTags) : [];

  return {
    id,
    enabled: raw.enabled !== false,
    label: String(raw.label ?? "").trim(),
    kind,
    formula: String(raw.formula ?? "").trim(),
    types,
    bypass,
    ignoreHardness,
    every,
    unit,
    timing,
    onActivate: raw.onActivate === true,
    save,
    saveDC,
    saveEffect,
    saveTags,
  };
}

/**
 * An instance's save DC, resolved against the item's roll data. Dice are not supported.
 *
 * @param {Item} item
 * @param {object} inst
 * @returns {number|null} - Null when blank or unusable.
 */
export function saveDCFor(item, inst) {
  const raw = String(inst.saveDC ?? "").trim();
  if (!raw) return null;

  const plain = Number(raw);
  if (Number.isFinite(plain)) return Math.floor(plain);

  try {
    const value = Roll.safeEval(Roll.replaceFormulaData(raw, item?.getRollData?.() ?? {}, { missing: 0 }));
    if (Number.isFinite(value)) return Math.floor(value);
  } catch (err) {
    console.error(`${MODULE_ID} | DoT: "${raw}" is not a usable save DC on ${item?.name}`, err);
  }
  return null;
}

/**
 * Whether a save result beats a DC. Natural 20 always passes and natural 1 always fails.
 *
 * @param {number} total
 * @param {number|null} natural
 * @param {number|null} dc
 * @returns {boolean|null} - Null when there is no DC to judge against.
 */
export function savePasses(total, natural, dc) {
  if (natural === 20) return true;
  if (natural === 1) return false;
  if (!Number.isFinite(dc)) return null;
  return total >= dc;
}

/**
 * The damage a row deals for a save outcome.
 *
 * @param {number} value
 * @param {string} effect - "half" | "negates"
 * @param {boolean} saved
 * @returns {number}
 */
export function afterSave(value, effect, saved) {
  if (!saved) return value;
  return effect === "negates" ? 0 : Math.floor(value / 2);
}

/**
 * Every instance configured on an item, in stored order.
 *
 * @param {Item} item
 * @returns {object[]}
 */
export function readInstances(item) {
  const stored = item?.getFlag?.(MODULE_ID, DOT_FLAG)?.instances;
  if (!stored || typeof stored !== "object") return [];
  return Object.entries(stored)
    .filter(([, raw]) => raw && typeof raw === "object")
    .map(([id, raw]) => normalize(id, raw));
}

/**
 * Whether an item's DoT is live right now.
 *
 * `isActive` is the system's own answer to this and already encodes every per-type rule we'd
 * otherwise have to restate: a buff is active, a physical item is equipped and undestroyed and not
 * buried in a container, an implant is implanted, a feat isn't disabled, and anything without a
 * notion of state (a feature, a racial trait) is simply always on.
 *
 * @param {Item} item
 * @returns {boolean}
 */
export function isLive(item) {
  return item?.isActive !== false;
}

/**
 * The initiative count an item's effect was created on, or null.
 *
 * PF1 stamps this onto a buff's Active Effect at activation (`system.initiative`), which is the same
 * datum its own initiative-based duration expiry reads. Nothing else records one — an equipped
 * weapon has no effect to carry it, and a buff switched on outside combat has no count to record.
 *
 * @param {Item} item
 * @returns {number|null}
 */
function recordedInitiative(item) {
  for (const ae of item?.effects ?? []) {
    const init = ae.system?.initiative;
    if (Number.isFinite(init)) return init;
  }
  return null;
}

/**
 * The actor that gave an item its effect, by uuid, or null.
 *
 * Read from `@sourceInfo.sourceActorUuid` in the item's roll data: astora-mod's Buff Delivery
 * stamps it on a delivered buff, and pf1-auras exposes it on every aura copy. Neither module is a
 * dependency; without them nothing has a source and the source timings fall back.
 *
 * @param {Item} item
 * @returns {string|null}
 */
export function sourceActorUuid(item) {
  try {
    const uuid = item?.getRollData?.()?.sourceInfo?.sourceActorUuid;
    return typeof uuid === "string" && uuid ? uuid : null;
  } catch (err) {
    return null;
  }
}

/**
 * The combatant in a combat that gave an item its effect, or null.
 *
 * @param {Combat} combat
 * @param {Item} item
 * @returns {Combatant|null}
 */
function sourceCombatant(combat, item) {
  const uuid = sourceActorUuid(item);
  if (!uuid) return null;
  return combat?.combatants?.find((c) => c.actor?.uuid === uuid) ?? null;
}

/**
 * The timing an instance actually fires on.
 *
 * `initiative` degrades to `turnStart` when there is no recorded count to compare against, which is
 * the common case for everything that isn't a buff activated mid-combat. Silently ticking on the
 * carrier's turn is a far better failure than an instance that never fires.
 *
 * A source timing degrades the same way, to the carrier's own turn start or end, when the item has
 * no source or its source isn't in the combat. Asked without a combat (the time-jump walk, the
 * `trigger` API) it answers with the stored timing.
 *
 * @param {Item} item
 * @param {object} inst
 * @param {Combat|null} [combat]
 * @returns {string}
 */
export function effectiveTiming(item, inst, combat = null) {
  const fallback = SOURCE_FALLBACK[inst.timing];
  if (fallback) {
    if (!combat) return inst.timing;
    return sourceCombatant(combat, item) ? inst.timing : fallback;
  }
  if (inst.timing !== "initiative") return inst.timing;
  return recordedInitiative(item) === null ? "turnStart" : "initiative";
}

/* -------------------------------------------- *
 *  Interval
 *
 *  An instance fires every N rounds, minutes, hours or days rather than every round. The unit of
 *  account is *world time*, not a round counter, for two reasons: it is the only clock that exists
 *  on both sides of the combat boundary, and it survives a reload, which an in-memory tally would
 *  not. Combat moves it 6 seconds a round (`Combat#getTimeDelta`), so the two agree.
 *
 *  Because PF1 leaves `CONFIG.time.turnTime` at zero, world time only moves when the *round*
 *  changes — every turn within a round shares one timestamp. That makes the round the atom: an
 *  interval is due for the whole of the round it falls in, so turn start, turn end and initiative
 *  all agree about which round that is.
 * -------------------------------------------- */

/**
 * Seconds in a combat round.
 *
 * @returns {number}
 */
export function roundSeconds() {
  return CONFIG.time.roundTime || 6;
}

/**
 * The interval's count, resolved against the item's roll data so `@item.level` scales it the way it
 * scales a damage formula. Dice are not meaningful in a schedule and are not supported; anything
 * unusable falls back to 1 rather than stopping the instance from ever firing.
 *
 * @param {Item} item
 * @param {object} inst
 * @returns {number}
 */
function intervalCount(item, inst) {
  const raw = String(inst.every ?? "").trim();
  if (!raw) return 1;

  const plain = Number(raw);
  if (Number.isFinite(plain)) return plain;

  try {
    const value = Roll.safeEval(Roll.replaceFormulaData(raw, item?.getRollData?.() ?? {}, { missing: 0 }));
    if (Number.isFinite(value)) return value;
  } catch (err) {
    console.error(`${MODULE_ID} | DoT: "${raw}" is not a usable interval on ${item?.name}`, err);
  }
  return 1;
}

/**
 * How long an instance waits between ticks, in seconds, snapped to a whole number of rounds and
 * never shorter than one — the round is the smallest slice anything here can fire in.
 *
 * @param {Item} item
 * @param {object} inst
 * @returns {number}
 */
export function intervalSeconds(item, inst) {
  const rs = roundSeconds();
  const unit = UNIT_SECONDS[inst.unit] ?? rs;
  const rounds = Math.round((intervalCount(item, inst) * unit) / rs);
  return Math.max(1, rounds) * rs;
}

/**
 * The moment an interval counts from.
 *
 * A buff's Active Effect carries the world time it was switched on at, which is exactly "when this
 * effect started" and is what a player means by *every hour*. Nothing else records one — an
 * equipped weapon has no effect to carry it — so those count from the world epoch instead, which
 * puts their ticks on clean multiples of the interval: every hour, on the hour.
 *
 * @param {Item} item
 * @returns {number}
 */
export function anchorTime(item) {
  for (const ae of item?.effects ?? []) {
    const start = ae.duration?.startTime;
    if (Number.isFinite(start)) return start;
  }
  return 0;
}

/**
 * When an instance next fires after a given moment.
 *
 * `k` starts at 1, never 0, which is what makes the first tick land one whole interval after the
 * effect started rather than the moment it does. "Also when it goes live" is the control for the
 * other behaviour, and it fires on the event rather than through this schedule.
 *
 * @param {Item} item
 * @param {object} inst
 * @param {number} after - World time, exclusive.
 * @returns {number}
 */
export function nextTickTime(item, inst, after) {
  const period = intervalSeconds(item, inst);

  // One round is the default, and it isn't a schedule at all — every round is its round. Anchoring
  // it would make a buff switched on partway through a round miss that round, which is a change to
  // how every instance configured before intervals existed behaves, and it would mean a formula
  // resolving to 1 round quietly differing from the same instance left at its default.
  const rs = roundSeconds();
  if (period <= rs) return after + rs;

  const anchor = anchorTime(item);
  const k = Math.max(1, Math.floor((after - anchor) / period) + 1);
  return anchor + k * period;
}

/**
 * Whether an instance's interval falls inside the round ending at `now`.
 *
 * @param {Item} item
 * @param {object} inst
 * @param {number} [now] - World time at the end of the round in question.
 * @returns {boolean}
 */
export function isDue(item, inst, now = game.time.worldTime) {
  return nextTickTime(item, inst, now - roundSeconds()) <= now;
}

/**
 * Narrow collected entries to the ones whose interval comes round in this slice.
 *
 * Kept separate from `collect()` so that `trigger()` and the time-jump walk — which ask "what is
 * configured here" rather than "what is due now" — are unaffected by it.
 *
 * @param {Array<{item:Item, inst:object}>} entries
 * @param {number} now
 * @returns {Array<{item:Item, inst:object}>}
 */
export function dueNow(entries, now) {
  return entries.filter(({ item, inst }) => isDue(item, inst, now));
}

/**
 * Every live, enabled, rollable instance on an actor matching a timing.
 *
 * @param {Actor} actor
 * @param {string} timing
 * @param {Combat|null} [combat] - Where source timings look for their source; see `effectiveTiming`.
 * @returns {Array<{item:Item, inst:object}>}
 */
export function collect(actor, timing, combat = null) {
  const out = [];
  for (const item of actor?.items ?? []) {
    if (!isLive(item)) continue;
    for (const inst of readInstances(item)) {
      if (!inst.enabled || !inst.formula) continue;
      if (effectiveTiming(item, inst, combat) !== timing) continue;
      out.push({ item, inst });
    }
  }
  return out;
}

/* -------------------------------------------- *
 *  Rolling
 * -------------------------------------------- */

/**
 * Roll one instance.
 *
 * Roll data comes from the *item*, so `@item.level` scales with a buff exactly as burning's formula
 * does, and the carrier's own actor data is reachable through the item's roll data as usual.
 *
 * @param {Item} item
 * @param {object} inst
 * @returns {Promise<Roll|null>}
 */
export async function rollInstance(item, inst) {
  const types = inst.kind === "healing" ? ["untyped"] : (inst.types.length ? inst.types : ["untyped"]);
  try {
    const roll = new pf1.dice.DamageRoll(inst.formula, item.getRollData(), { damageType: types });
    await roll.evaluate();
    return roll;
  } catch (err) {
    console.error(`${MODULE_ID} | DoT: "${inst.formula}" failed to roll on ${item.name}`, err);
    return null;
  }
}

/**
 * Roll an instance, or reuse the roll already made for it this tick.
 *
 * A source-timed tick rolls once for every carrier: copies of one aura, or of one delivered buff,
 * share their item name and instance id, so that pair is the key. Without a cache every call rolls.
 * The promise is cached rather than the roll so two callers can never both roll.
 *
 * @param {Item} item
 * @param {object} inst
 * @param {Map<string, Promise<Roll|null>>|null} cache
 * @returns {Promise<Roll|null>}
 */
function rollFor(item, inst, cache) {
  if (!cache) return rollInstance(item, inst);
  const key = `${item.name}|${inst.id}`;
  if (!cache.has(key)) cache.set(key, rollInstance(item, inst));
  return cache.get(key);
}

/**
 * Whether an actor is vulnerable to any of a set of damage types.
 *
 * PF1's own apply-damage dialog leaves vulnerability *off* by default and waits for a human to tick
 * the box. A tick has no human, and burning already auto-applies vulnerability, so we apply it here
 * too — as a multiplier on the rolled value before reduction, matching the order the dialog uses
 * (vulnerability increases what lands, resistance then subtracts from it).
 *
 * @param {Actor} actor
 * @param {string[]} types
 * @returns {boolean}
 */
export function isVulnerable(actor, types) {
  const dv = actor?.system?.traits?.dv?.total;
  if (!dv?.has) return false;
  return types.some((t) => dv.has(t));
}

/* -------------------------------------------- *
 *  Reduction (the system's own math, headless)
 * -------------------------------------------- */

/**
 * A minimal stand-in for an `ItemAction`, carrying the instance's bypass chips.
 *
 * `ApplyDamage._evaluateAttack()` reads only a handful of properties off the action it's given and
 * returns immediately when given none at all, so this is enough to feed the material and alignment
 * penetration the real thing would. Note that "magic" rides in as a material rather than through
 * `isMagic`: the dialog's `isMagic` is derived solely from an enhancement bonus, but every place
 * that consults it also consults `materials`, so adding the id directly gets DR/magic penetrated
 * without pretending the DoT came from a +1 weapon (which would drag in the whole enhancement
 * material-penetration table).
 *
 * @param {string[]} bypass - Material and alignment ids.
 * @returns {object}
 */
function fakeAction(bypass) {
  const chosen = new Set(bypass ?? []);
  const alignments = {};
  for (const id of Object.keys(pf1.config.damageResistances)) alignments[id] = chosen.has(id);

  return {
    // Truthy so the alignment loop runs; its own `alignments` are the fallback ours take priority over.
    item: { alignments: {} },
    actor: null,
    enhancementBonus: 0,
    normalMaterial: null,
    addonMaterial: [...chosen].filter((id) => !(id in pf1.config.damageResistances)),
    alignments,
  };
}

/**
 * Options the system would apply for this damage against this actor, DR/ER/hardness/immunity
 * included — obtained by building the apply-damage dialog and never showing it.
 *
 * This is the single most version-fragile point in the feature, so failure is contained: a throw
 * here means the tick lands unreduced with an error in the console, rather than not landing at all.
 *
 * @param {Actor} actor
 * @param {number} value - Total damage before reduction.
 * @param {object[]} instances - `DamagePartModel`s carrying per-type values.
 * @param {string[]} bypass
 * @param {boolean} [ignoreHardness]
 * @returns {{options:object, reduction:object}|null}
 */
export function reductionFor(actor, value, instances, bypass, ignoreHardness = false) {
  try {
    const app = new pf1.applications.ApplyDamage({
      value,
      instances,
      targets: [actor],
      action: fakeAction(bypass),
    });

    const target = app.targets.get(actor.uuid) ?? app.targets.first();
    if (!target) return null;

    // Switch hardness off the same way the dialog's own checkbox does, then recompute. Skipped
    // entirely if `_refreshTarget` ever goes away, so the worst case is hardness still applying
    // rather than a stale total that counted it twice.
    if (ignoreHardness && target.hardness?.active && typeof app._refreshTarget === "function") {
      target.hardness.active = false;
      app._refreshTarget(target.uuid);
    }

    // Strip the dialog's UI-context flags — nothing about this application was interactive, and
    // other modules key behavior off them. Everything else — including any marker another module's
    // wrapper stamped on the call above — is passed through untouched.
    const { interactive, dialog, element, event, message, ...options } = app._getTargetDamageOptions(target);

    return { options, reduction: target.reduction ?? {} };
  } catch (err) {
    console.error(`${MODULE_ID} | DoT: reduction unavailable, applying unreduced`, err);
    return null;
  }
}

/* -------------------------------------------- *
 *  Resolution
 * -------------------------------------------- */

/**
 * Roll a set of instances and apply them, bucketed so that everything sharing one application is
 * applied as one call.
 *
 * A bucket is one `applyDamage()`, which means its damage reduction is consumed *once* across every
 * instance inside it — the same way an attack's several damage parts share the target's DR. Buckets
 * split on the things that can't share an application: the source item, damage versus healing,
 * lethal versus nonlethal (a whole-application flag), and the bypass set (materials are a property
 * of the application, not of an instance).
 *
 * @param {Actor} actor
 * @param {Array<{item:Item, inst:object}>} entries
 * @returns {Promise<object[]>} - Per-bucket results, for the chat card.
 */
async function resolve(actor, entries, cache = null) {
  /** @type {Map<string, object>} */
  const buckets = new Map();

  for (const { item, inst } of entries) {
    const roll = await rollFor(item, inst, cache);
    if (!roll) continue;

    const rolled = Math.max(0, Math.floor(roll.total || 0));
    const vulnerable = inst.kind === "damage" && isVulnerable(actor, inst.types);
    const value = vulnerable ? Math.floor(rolled * 1.5) : rolled;

    const nonlethal = inst.types.includes("nonlethal");
    const key = [item.id, inst.kind, nonlethal, inst.ignoreHardness, [...inst.bypass].sort().join(",")].join("|");

    if (!buckets.has(key)) {
      buckets.set(key, {
        item,
        kind: inst.kind,
        nonlethal,
        bypass: inst.bypass,
        ignoreHardness: inst.ignoreHardness,
        rows: [],
        rolls: [],
        raw: 0,
      });
    }
    const bucket = buckets.get(key);
    bucket.rows.push({ inst, roll, rolled, value, vulnerable });
    bucket.rolls.push(roll);
    bucket.raw += value;
  }

  const results = [];
  for (const bucket of buckets.values()) {
    results.push(await applyBucket(actor, bucket));
  }
  return results;
}

/**
 * Apply one bucket and describe what happened.
 *
 * @param {Actor} actor
 * @param {object} bucket
 * @returns {Promise<object>}
 */
async function applyBucket(actor, bucket) {
  if (bucket.raw <= 0) return { ...bucket, applied: 0, reduction: {} };

  // Healing skips the reduction machinery entirely — PF1's own pipeline does no DR/ER on a negative
  // value, and there is nothing sensible for hardness or immunity to mean here.
  //
  // The source item rides along so pf1-critical-effects' healing suppression can tell what kind of
  // healing this is: an `ex` regeneration is natural, a supernatural one is not, and PF1's own
  // ability type on the item is the distinction. Without it every DoT heal is unclassifiable and
  // fails closed against any suppression, magic-only ones included.
  if (bucket.kind === "healing") {
    await actor.applyDamage(-bucket.raw, { item: bucket.item });
    return { ...bucket, applied: bucket.raw, reduction: {} };
  }

  const instances = bucket.rows.map((row) => {
    const part = new pf1.models.action.DamagePartModel({
      types: row.inst.types.length ? row.inst.types : ["untyped"],
    });
    part.value = row.value;
    return part;
  });

  const computed = reductionFor(actor, bucket.raw, instances, bucket.bypass, bucket.ignoreHardness);
  const options = { ...(computed?.options ?? {}), asNonlethal: bucket.nonlethal };
  const reduction = computed?.reduction ?? {};

  const applied = Math.max(0, bucket.raw - (Number(options.reduction) || 0));
  if (applied > 0) await actor.applyDamage(bucket.raw, options);

  return { ...bucket, applied, reduction };
}

/* -------------------------------------------- *
 *  Chat card
 * -------------------------------------------- */

/**
 * Escape a value for interpolation into markup.
 *
 * @param {*} value
 * @returns {string}
 */
export function esc(value) {
  return foundry.utils.escapeHTML(String(value ?? ""));
}

/**
 * Human-readable names for a set of damage type ids.
 *
 * @param {string[]} types
 * @returns {string}
 */
export function typeLabel(types) {
  if (!types.length) return "";
  return types.map((t) => pf1.registry.damageTypes.get(t)?.name ?? t).join(", ");
}

/**
 * Summarize what the target's defences did to a bucket, so a reduced number never reads as a
 * miscalculation. Empty when everything landed.
 *
 * @param {object} result
 * @returns {string}
 */
function mitigationNote(result) {
  const parts = [];
  const r = result.reduction ?? {};

  if (result.rows.some((row) => row.vulnerable)) parts.push(game.i18n.localize("BLD.DoT.Note.Vulnerable"));
  if (r.immunized > 0) parts.push(game.i18n.format("BLD.DoT.Note.Immune", { amount: r.immunized }));
  if (r.physical > 0) parts.push(game.i18n.format("BLD.DoT.Note.DR", { amount: r.physical }));
  if (r.energy > 0) parts.push(game.i18n.format("BLD.DoT.Note.Resisted", { amount: r.energy }));
  if (r.hardness > 0) parts.push(game.i18n.format("BLD.DoT.Note.Hardness", { amount: r.hardness }));

  return parts.length ? `<span class="bld-dot-note">(${parts.join("; ")})</span>` : "";
}

/**
 * Post one consolidated card per actor per tick.
 *
 * One card rather than one per instance is a deliberate choice: a bloated chat log is a known cause
 * of UI lag, and a four-instance item across a six-round fight is the difference between six
 * messages and twenty-four.
 *
 * @param {Actor} actor
 * @param {object[]} results
 */
async function postCard(actor, results) {
  const live = results.filter((r) => r.rows.length);
  if (!live.length) return;

  const blocks = live.map((result) => {
    const rows = result.rows
      .map((row, index) => {
        const label = row.inst.label || game.i18n.format("BLD.DoT.InstanceN", { n: index + 1 });
        const types = typeLabel(row.inst.types);
        return `<li class="bld-dot-row">
          <span class="bld-dot-label">${esc(label)}</span>
          <span class="bld-dot-roll" data-tooltip="${esc(row.roll.formula)}">${esc(row.roll.formula)}</span>
          <span class="bld-dot-value">${row.value}</span>
          ${types ? `<span class="bld-dot-types">${esc(types)}</span>` : ""}
        </li>`;
      })
      .join("");

    const key = result.kind === "healing" ? "BLD.DoT.Healed" : "BLD.DoT.Damaged";
    const outcome =
      result.applied > 0
        ? game.i18n.format(key, { total: result.applied })
        : game.i18n.localize("BLD.DoT.Negated");

    return `<div class="bld-dot-bucket bld-dot-${result.kind}">
      <p class="bld-dot-source"><i class="fa-solid ${result.kind === "healing" ? "fa-heart-pulse" : "fa-hourglass-half"}"></i> ${esc(result.item.name)}</p>
      <ul class="bld-dot-rows">${rows}</ul>
      <p class="bld-dot-outcome">${outcome} ${mitigationNote(result)}</p>
    </div>`;
  });

  const content = `<div class="bld-dot-card" data-tooltip-class="bld-tooltip">
    <p class="bld-dot-title"><strong>${esc(actor.name)}</strong></p>
    ${blocks.join("")}
  </div>`;

  // The rolls are what make Dice So Nice animate; Foundry leaves our content alone because it has
  // child elements, so they don't render a second time as a dice tray.
  await ChatMessage.create({
    content,
    rolls: live.flatMap((r) => r.rolls),
    speaker: ChatMessage.getSpeaker({ actor }),
    whisper: cardWhisper(actor),
  });
}

/**
 * Who a card for several carriers is whispered to: every carrier's owners, when private cards are on.
 *
 * @param {Actor[]} actors
 * @returns {string[]}
 */
function whisperAll(actors) {
  return [...new Set(actors.flatMap((a) => cardWhisper(a)))];
}

/**
 * Post one card for a source-timed tick: the shared rolls once per source item, then a line for each
 * carrier with what landed on it and why. DESIGN-DOT.md §Source timings
 *
 * @param {Actor} source
 * @param {Array<{actor:Actor, results:object[]}>} carriers
 */
async function postSourceCard(source, carriers) {
  /** @type {Map<string, {result:object, hits:Array<{actor:Actor, result:object}>}>} */
  const blocks = new Map();
  const rolls = new Set();

  for (const { actor, results } of carriers) {
    for (const result of results) {
      if (!result.rows.length) continue;
      const key = [result.item.name, result.kind, result.nonlethal, result.ignoreHardness, [...result.bypass].sort().join(",")].join("|");
      let block = blocks.get(key);
      if (!block) blocks.set(key, (block = { result, hits: [] }));
      block.hits.push({ actor, result });
      for (const roll of result.rolls) rolls.add(roll);
    }
  }
  if (!blocks.size) return;

  const html = [...blocks.values()].map(({ result, hits }) => {
    const rows = result.rows
      .map((row, index) => {
        const label = row.inst.label || game.i18n.format("BLD.DoT.InstanceN", { n: index + 1 });
        const types = typeLabel(row.inst.types);
        return `<li class="bld-dot-row">
          <span class="bld-dot-label">${esc(label)}</span>
          <span class="bld-dot-roll" data-tooltip="${esc(row.roll.formula)}">${esc(row.roll.formula)}</span>
          <span class="bld-dot-value">${row.rolled}</span>
          ${types ? `<span class="bld-dot-types">${esc(types)}</span>` : ""}
        </li>`;
      })
      .join("");

    const key = result.kind === "healing" ? "BLD.DoT.Healed" : "BLD.DoT.Damaged";
    const lines = hits
      .map(({ actor, result: hit }) => {
        const outcome =
          hit.applied > 0 ? game.i18n.format(key, { total: hit.applied }) : game.i18n.localize("BLD.DoT.Negated");
        return `<li class="bld-dot-hit"><strong>${esc(actor.name)}</strong> ${outcome} ${mitigationNote(hit)}</li>`;
      })
      .join("");

    return `<div class="bld-dot-bucket bld-dot-${result.kind}">
      <p class="bld-dot-source"><i class="fa-solid ${result.kind === "healing" ? "fa-heart-pulse" : "fa-hourglass-half"}"></i> ${esc(result.item.name)}</p>
      <ul class="bld-dot-rows">${rows}</ul>
      <ul class="bld-dot-hits">${lines}</ul>
    </div>`;
  });

  await ChatMessage.create({
    content: `<div class="bld-dot-card" data-tooltip-class="bld-tooltip">
      <p class="bld-dot-title"><strong>${esc(source.name)}</strong></p>
      ${html.join("")}
    </div>`,
    rolls: [...rolls],
    speaker: ChatMessage.getSpeaker({ actor: source }),
    whisper: whisperAll(carriers.map((c) => c.actor)),
  });
}

/* -------------------------------------------- *
 *  Saves
 *
 *  An instance with a save never lands on its own. It is rolled on the tick and posted as a PF1
 *  action card: the system's own template, damage, Apply / Apply Half and save button, with the
 *  carrier as the card's target. Everything that handles a spell's damage card handles this one,
 *  pf1-roll-requests' automatic save request included. DESIGN-DOT.md §Saves
 * -------------------------------------------- */

/**
 * The token a card targets for an actor, or null.
 *
 * @param {Actor} actor
 * @returns {TokenDocument|null}
 */
function cardToken(actor) {
  return actor.token ?? actor.getActiveTokens(false, true)[0] ?? null;
}

/**
 * Roll every saving instance and group them: one card per source item, save, DC and effect.
 * Values are the raw rolls; vulnerability is left to whatever applies the card, as for a spell.
 *
 * @param {Array<{item:Item, inst:object}>} entries
 * @returns {Promise<object[]>}
 */
async function rollSaveGroups(entries) {
  /** @type {Map<string, object>} */
  const groups = new Map();

  for (const { item, inst } of entries) {
    const roll = await rollInstance(item, inst);
    if (!roll) continue;

    const dc = saveDCFor(item, inst);
    const key = [item.id, inst.save, dc, inst.saveEffect, [...inst.saveTags].sort().join(",")].join("|");
    if (!groups.has(key)) {
      groups.set(key, { item, save: inst.save, dc, effect: inst.saveEffect, tags: inst.saveTags, labels: [], rolls: [], types: [] });
    }
    const group = groups.get(key);
    if (inst.label) group.labels.push(inst.label);
    group.rolls.push(roll);
    group.types.push(inst.types.length ? inst.types : ["untyped"]);
  }

  return [...groups.values()];
}

/**
 * Roll the saving instances of a source-timed tick and group them across carriers: one card per
 * source item name, save, DC and effect, each roll made once and every carrier a target.
 *
 * @param {Array<{actor:Actor, entries:Array<{item:Item, inst:object}>}>} carriers
 * @param {Map} cache - Shared with the tick's other rolls.
 * @returns {Promise<object[]>}
 */
async function rollSourceSaveGroups(carriers, cache) {
  /** @type {Map<string, object>} */
  const groups = new Map();

  for (const { actor, entries } of carriers) {
    for (const { item, inst } of entries) {
      const roll = await rollFor(item, inst, cache);
      if (!roll) continue;

      const dc = saveDCFor(item, inst);
      const key = [item.name, inst.save, dc, inst.saveEffect, [...inst.saveTags].sort().join(",")].join("|");
      if (!groups.has(key)) {
        groups.set(key, {
          item,
          save: inst.save,
          dc,
          effect: inst.saveEffect,
          tags: inst.saveTags,
          labels: [],
          rolls: [],
          types: [],
          seen: new Set(),
          actors: [],
        });
      }
      const group = groups.get(key);
      if (!group.seen.has(inst.id)) {
        group.seen.add(inst.id);
        if (inst.label) group.labels.push(inst.label);
        group.rolls.push(roll);
        group.types.push(inst.types.length ? inst.types : ["untyped"]);
      }
      if (!group.actors.includes(actor)) group.actors.push(actor);
    }
  }

  return [...groups.values()];
}

/**
 * Post one save group as a PF1 action card.
 *
 * A source-timed group carries every carrier, all of them targets on one card, which Roll Requests
 * converts into one request with a row each. `system.actor` and `system.item` stay the first
 * carrier's, so the system's own lookups resolve; the speaker is the source.
 *
 * @param {Actor|Actor[]} carriers
 * @param {object} group
 * @param {object} [opts]
 * @param {Actor} [opts.speaker] - Who the card is from, when not the (first) carrier.
 */
async function postSaveCard(carriers, group, { speaker = null } = {}) {
  const { item, save, dc, effect, rolls } = group;
  const actors = Array.isArray(carriers) ? carriers : [carriers];
  const actor = actors[0];
  const token = cardToken(actor);
  const targetTokens = actors
    .map((a) => ({ actor: a, token: cardToken(a) }))
    .filter((entry) => !!entry.token);
  const saveLabel = game.i18n.localize(pf1.config.savingThrows[save] ?? save);
  const total = rolls.reduce((sum, r) => sum + Math.max(0, Math.floor(r.total || 0)), 0);
  const nonlethal = group.types.every((t) => t.includes("nonlethal"));

  const damageRows = rolls.map((roll, i) => ({
    normal: {
      inlineRoll: roll.toAnchor({ classes: ["inline-dsn-hidden"] }),
      damageType: new pf1.models.action.DamagePartModel({ types: group.types[i] }),
    },
  }));

  const summary = game.i18n.format("BLD.DoT.Save.Summary", {
    save: saveLabel,
    effect: game.i18n.localize(`BLD.DoT.SaveEffect.${effect}`).toLocaleLowerCase(),
  });

  const templateData = {
    actor,
    item: { _id: item.id, type: item.type },
    tokenUuid: token?.uuid,
    header: { image: item.img },
    name: item.name,
    description: `<p>${esc(summary)}</p>`,
    targets: targetTokens.map((entry) => ({ uuid: entry.token.uuid, img: entry.actor.img, actor: entry.actor })),
    hasSave: true,
    save: {
      dc,
      type: save,
      label: game.i18n.format("PF1.SavingThrowButtonLabel", {
        type: saveLabel,
        dc: Number.isFinite(dc) ? String(dc) : "?",
      }),
      gmSensitiveLabel: game.i18n.format("PF1.SavingThrowButtonLabelGMSensitive", { save: saveLabel }),
    },
    attacks: [
      {
        hasAttack: false,
        hasDamage: true,
        notesOnly: false,
        hasCritConfirm: false,
        hasCards: false,
        isHealing: false,
        nonlethal,
        damage: {
          flavor: group.labels.length ? group.labels.join(", ") : game.i18n.localize("PF1.Damage"),
          total,
          half: Math.floor(total / 2),
        },
        damageRows,
        effectNotesHTML: "",
      },
    ],
  };

  let content = await renderTemplate("systems/pf1/templates/chat/attack-roll.hbs", templateData);

  // A save that negates leaves nothing to halve.
  if (effect === "negates") {
    const tpl = document.createElement("template");
    tpl.innerHTML = content;
    for (const a of tpl.content.querySelectorAll('a[data-action="applyDamage"][data-ratio="0.5"]')) a.remove();
    content = tpl.innerHTML;
  }

  await ChatMessage.create({
    type: "action",
    content,
    rolls,
    speaker: speaker ? ChatMessage.getSpeaker({ actor: speaker }) : ChatMessage.getSpeaker({ actor, token }),
    whisper: whisperAll(actors),
    system: {
      actor: actor.uuid,
      item: { id: item.id, name: item.name },
      rolls: { attacks: [{ damage: rolls.map((r) => r.toJSON()) }] },
      save: Number.isFinite(dc) ? { dc, type: save } : { type: save },
      targets: targetTokens.map((entry) => entry.token.uuid),
      config: { nonlethal },
    },
    // Save Against rides the card, where the save button and Roll Requests' auto-save read it.
    flags: { [MODULE_ID]: { dotSave: true }, ...saveTagsFlag(group.tags) },
  });
}

/* -------------------------------------------- *
 *  Tick
 * -------------------------------------------- */

/**
 * Roll, apply and report a set of instances for one actor.
 *
 * @param {Actor} actor
 * @param {Array<{item:Item, inst:object}>} entries
 */
async function tick(actor, entries) {
  if (!entries.length) return;
  try {
    const results = await resolve(actor, entries.filter(({ inst }) => !inst.save));
    await postCard(actor, results);
    for (const group of await rollSaveGroups(entries.filter(({ inst }) => !!inst.save))) {
      await postSaveCard(actor, group);
    }
  } catch (err) {
    console.error(`${MODULE_ID} | DoT: tick failed for ${actor?.name}`, err);
  }
}

/**
 * Tick one timing for one combatant, skipping the defeated.
 *
 * @param {Combatant|null} combatant
 * @param {string} timing
 * @param {number} now - World time of the round this tick belongs to.
 */
async function tickCombatant(combatant, timing, now) {
  const actor = combatant?.actor;
  if (!actor || combatant.isDefeated) return;
  await tick(actor, dueNow(collect(actor, timing, combatant.combat ?? combatant.parent ?? null), now));
}

/**
 * Everyone who could be carrying an effect sourced by a combatant: each combatant's actor and each
 * actor with a token on the combat's scene, deduplicated. Defeated combatants are skipped, as they
 * are for every other timing.
 *
 * @param {Combat} combat
 * @returns {Actor[]}
 */
function carrierActors(combat) {
  const out = new Map();
  const defeated = new Set();
  for (const combatant of combat.combatants) {
    const actor = combatant.actor;
    if (!actor) continue;
    if (combatant.isDefeated) defeated.add(actor.uuid);
    else out.set(actor.uuid, actor);
  }
  for (const token of combat.scene?.tokens ?? canvas.scene?.tokens ?? []) {
    const actor = token.actor;
    if (actor && !defeated.has(actor.uuid)) out.set(actor.uuid, actor);
  }
  return [...out.values()];
}

/**
 * Tick every instance, on any carrier, that follows this combatant's turn: one roll per instance,
 * one card for every carrier. DESIGN-DOT.md §Source timings
 *
 * The source ticks even when defeated: an effect outlasts the creature that gave it.
 *
 * @param {Combat} combat
 * @param {Combatant|null} combatant - Whose turn it is (or was).
 * @param {"sourceTurnStart"|"sourceTurnEnd"} timing
 * @param {number} now - World time of the round this tick belongs to.
 */
async function tickSource(combat, combatant, timing, now) {
  const source = combatant?.actor;
  if (!source) return;

  const carriers = [];
  for (const actor of carrierActors(combat)) {
    const entries = dueNow(collect(actor, timing, combat), now).filter(
      ({ item }) => sourceActorUuid(item) === source.uuid
    );
    if (entries.length) carriers.push({ actor, entries });
  }
  if (!carriers.length) return;

  const cache = new Map();
  try {
    const plain = [];
    for (const { actor, entries } of carriers) {
      const free = entries.filter(({ inst }) => !inst.save);
      if (free.length) plain.push({ actor, results: await resolve(actor, free, cache) });
    }
    await postSourceCard(source, plain);

    const saving = carriers
      .map(({ actor, entries }) => ({ actor, entries: entries.filter(({ inst }) => !!inst.save) }))
      .filter(({ entries }) => entries.length);
    for (const group of await rollSourceSaveGroups(saving, cache)) {
      await postSaveCard(group.actors, group, { speaker: source });
    }
  } catch (err) {
    console.error(`${MODULE_ID} | DoT: source tick failed for ${source.name}`, err);
  }
}

/**
 * Initiative-timed instances, for every combatant carrying one whose recorded count the turn order
 * has now reached.
 *
 * PF1's own initiative-based expiry asks the same question — "is the current initiative at or below
 * the count this was created on" — but only needs to answer it once, because the effect it expires
 * then goes away. A recurring tick has to answer it once *per round*, since every combatant later in
 * the order also satisfies it, hence the guard.
 *
 * @param {Combat} combat
 * @param {number} now - World time of the round this tick belongs to.
 */
async function tickInitiative(combat, now) {
  const current = combat.combatant?.initiative;
  if (!Number.isFinite(current)) return;

  let guard = fired.get(combat.id);
  if (!guard || guard.round !== combat.round) {
    guard = { round: combat.round, keys: new Set() };
    fired.set(combat.id, guard);
  }

  for (const combatant of combat.combatants) {
    const actor = combatant?.actor;
    if (!actor || combatant.isDefeated) continue;

    const due = [];
    for (const entry of dueNow(collect(actor, "initiative", combat), now)) {
      const recorded = recordedInitiative(entry.item);
      if (recorded === null || current > recorded) continue;

      const key = `${actor.id}:${entry.item.id}:${entry.inst.id}`;
      if (guard.keys.has(key)) continue;
      guard.keys.add(key);
      due.push(entry);
    }

    await tick(actor, due);
  }
}

/**
 * How far this combat update moves the world clock.
 *
 * Foundry v13 carries it as `worldTime.delta`, earlier versions as `advanceTime`. The clock itself
 * is moved by the server in a separate write, so `game.time.worldTime` may or may not have caught
 * up by the time this hook runs — PF1 caches it for the same reason (combat.mjs, `_onUpdate`).
 *
 * Adding the delta is right when it hasn't, and one round early when it has. Either way the offset
 * is the same on every round of a combat, so an interval still fires once per period; the cost is
 * at most a six-second phase shift, never a missed or doubled tick. The same is true of an
 * unrecognized option shape, which reads as zero.
 *
 * @param {object} options
 * @returns {number}
 */
function worldTimeDelta(options) {
  const delta = options?.worldTime?.delta ?? options?.advanceTime;
  return Number.isFinite(delta) ? delta : 0;
}

/**
 * `updateCombat` handler — the only scheduled entry point.
 *
 * Turn boundaries are the only clock a DoT has, so nothing ticks outside combat. Order matches the
 * system's own turn processing: the turn that just ended, then the one starting, then initiative.
 *
 * @param {Combat} combat
 * @param {object} changed
 * @param {object} [options]
 */
async function onUpdateCombat(combat, changed, options) {
  if (!isActiveGM()) return; // exactly one executor
  if (!combat.started) return;
  if (changed.round === undefined && changed.turn === undefined) return;

  // The round this update moves *into*, and the one it leaves. They differ only when the round
  // rolled over, which is the only thing that moves the clock — so a turn-end tick is judged
  // against the round it actually happened in rather than the one just starting.
  const delta = worldTimeDelta(options);
  const ending = game.time.worldTime;
  const now = ending + delta;

  const previous = cursors.get(combat.id);
  const position = { round: combat.round, turn: combat.turn, combatantId: combat.combatant?.id ?? null };
  cursors.set(combat.id, position);

  // Grouped initiative (astora): a reorder only moves the cursor. A walk step starts the new
  // member's turn but ends nobody's — the member left behind ends with the group, through
  // `onGroupTurnEnd` below.
  const groupKind = groupTurnKind(options);
  if (groupKind === "reanchor") return;

  // Rewinding the tracker, or re-reading a position we already processed, must not deal damage.
  if (previous) {
    const forward =
      position.round > previous.round ||
      (position.round === previous.round && position.turn > previous.turn);
    if (!forward) return;

    if (groupKind !== "walk") {
      const ended = combat.combatants.get(previous.combatantId) ?? null;
      await tickCombatant(ended, "turnEnd", ending);
      await tickSource(combat, ended, "sourceTurnEnd", ending);
    }
  }

  await tickCombatant(combat.combatant ?? null, "turnStart", now);
  await tickSource(combat, combat.combatant ?? null, "sourceTurnStart", now);
  await tickInitiative(combat, now);
}

/**
 * `astoraGroupTurnEnd` handler: grouped initiative ended a group's turn.
 *
 * The ordinary cursor path above already ticks the participant the pointer was parked on (it
 * is `combat.previous`); every other participant's `turnEnd` is ticked here. Judged against the
 * current clock, the same as the cursor path's `ending`.
 *
 * @param {Combat} combat
 * @param {Combatant[]} participants
 */
async function onGroupTurnEnd(combat, participants) {
  if (!isActiveGM()) return;
  if (!combat?.started) return;
  const parked = combat.previous?.combatantId ?? null;
  const ending = game.time.worldTime;
  for (const combatant of participants ?? []) {
    if (combatant?.id === parked) continue;
    await tickCombatant(combatant, "turnEnd", ending);
    await tickSource(combat, combatant, "sourceTurnEnd", ending);
  }
}

/** Forget a combat's bookkeeping when it ends. */
function onDeleteCombat(combat) {
  cursors.delete(combat.id);
  fired.delete(combat.id);
}

/* -------------------------------------------- *
 *  Tick on activation
 * -------------------------------------------- */

/**
 * Whether an update is the moment an item became live.
 *
 * Read from the diff rather than by comparing states, because `updateItem` is the only hook that
 * reaches every client — `preUpdateItem` fires solely on the client that made the change, so a
 * player toggling a buff would never reach the GM that has to act on it. Foundry only includes keys
 * that actually changed, so the presence of the flag in `changed` *is* the transition.
 *
 * @param {Item} item
 * @param {object} changed
 * @returns {boolean}
 */
function becameLive(item, changed) {
  const system = changed?.system ?? {};
  if (item.type === "buff") return system.active === true;
  if ("equipped" in system) return system.equipped === true;
  if ("implanted" in system) return system.implanted === true;
  if ("disabled" in system) return system.disabled === false;
  return false;
}

/**
 * Deal the opening tick for instances that asked for one.
 *
 * Unlike the scheduled timings this fires outside combat too. It's an event, not a schedule — the
 * thing happened, and refusing to resolve it because no combat is running would just lose it.
 *
 * @param {Item} item
 */
async function tickOnActivate(item) {
  const actor = item?.actor;
  if (!actor || !isLive(item)) return;

  const due = readInstances(item)
    .filter((inst) => inst.enabled && inst.formula && inst.onActivate)
    .map((inst) => ({ item, inst }));

  await tick(actor, due);
}

/* -------------------------------------------- *
 *  API
 * -------------------------------------------- */

/**
 * Resolve an Item from an Item or a UUID string.
 *
 * @param {Item|string} ref
 * @returns {Item|null}
 */
function resolveItem(ref) {
  if (ref instanceof Item) return ref;
  if (typeof ref === "string") {
    const doc = fromUuidSync(ref);
    return doc instanceof Item ? doc : null;
  }
  return null;
}

export const DotAPI = {
  /** Every instance configured on an item. */
  list: (ref) => readInstances(resolveItem(ref)),

  /** Whether an item's DoT is currently live. */
  isLive: (ref) => isLive(resolveItem(ref)),

  /**
   * What an item's instances are scheduled to do: how far apart their ticks are, when the interval
   * counts from, and when each one next comes due. For checking a configuration by hand.
   *
   * @param {Item|string} ref
   * @returns {object[]}
   */
  schedule: (ref) => {
    const item = resolveItem(ref);
    const now = game.time.worldTime;
    return readInstances(item).map((inst) => ({
      id: inst.id,
      label: inst.label,
      every: `${inst.every} ${inst.unit}`,
      rounds: intervalSeconds(item, inst) / roundSeconds(),
      anchor: anchorTime(item),
      next: nextTickTime(item, inst, now),
      dueNow: isDue(item, inst, now),
    }));
  },

  /**
   * Roll and apply every instance on an actor matching a timing, right now — the interval is
   * deliberately ignored, since the point is to see a configuration resolve without waiting for it.
   * Intended for macros and for testing.
   *
   * @param {Actor|Token|TokenDocument|string} target
   * @param {string} [timing]
   */
  trigger: async (target, timing = "turnStart") => {
    const actor = resolveActor(target);
    if (!actor) {
      ui.notifications.error(game.i18n.localize("BLD.DoT.Error.NoTarget"));
      return;
    }
    await tick(actor, collect(actor, timing));
  },
};

/* -------------------------------------------- *
 *  Registration
 * -------------------------------------------- */

Hooks.once("init", () => {
  const mod = game.modules.get(MODULE_ID);
  mod.api ??= {};
  mod.api.dot = DotAPI;
  globalThis.pf1DamageOverTime = DotAPI; // convenience for macros

  // Covers the bleed and burning cards too.
  game.settings.register(MODULE_ID, SETTING_PRIVATE_CARDS, {
    name: "BLD.Settings.PrivateCards.Name",
    hint: "BLD.Settings.PrivateCards.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
  });
});

Hooks.on("updateCombat", onUpdateCombat);
// Fired only by astora-mod's grouped initiative; inert without it.
Hooks.on("astoraGroupTurnEnd", onGroupTurnEnd);
Hooks.on("deleteCombat", onDeleteCombat);

Hooks.on("updateItem", (item, changed) => {
  if (!isActiveGM()) return;
  if (!item.actor) return;
  if (!becameLive(item, changed)) return;
  tickOnActivate(item);
});

Hooks.on("createItem", (item) => {
  if (!isActiveGM()) return;
  if (!item.actor) return;
  tickOnActivate(item);
});
