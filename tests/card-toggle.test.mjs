// A card ends a fire or a bleed only when asked, and Undo brings back exactly what it removed
// (src/scripts/card-toggle.mjs, burning.mjs, bleed-healing.mjs).
//
// Run from the module root:  node tests/card-toggle.test.mjs

import assert from "node:assert/strict";

const ID = "pf1-bleed-effects";
const listeners = {};
globalThis.Hooks = {
  on: (name, fn) => (listeners[name] ??= []).push(fn),
  once: (name, fn) => (listeners[name] ??= []).push(fn),
};
const fire = (name, ...args) => (listeners[name] ?? []).map((fn) => fn(...args));
const settle = () => new Promise((r) => setTimeout(r, 5));

const getPath = (o, p) => p.split(".").reduce((v, k) => v?.[k], o);
const setPath = (o, p, v) => {
  const keys = p.split(".");
  const last = keys.pop();
  keys.reduce((t, k) => (t[k] ??= {}), o)[last] = structuredClone(v);
};

let nextId = 0;
globalThis.foundry = {
  utils: {
    deepClone: (v) => structuredClone(v),
    escapeHTML: (s) => s,
    randomID: () => `id${++nextId}`,
    getProperty: getPath,
  },
};
globalThis.Item = class {};
globalThis.CONFIG = {};
globalThis.CONST = {};
globalThis.pf1 = { config: { abilities: {} }, dice: { RollPF: {
  safeRoll: async () => ({ total: 7 }),
  safeRollSync: (f, d, c, o, { minimize } = {}) => ({ total: minimize ? 2 : 12 }),
} } };

const actors = new Map();
globalThis.fromUuidSync = (uuid) => actors.get(uuid) ?? null;

/** Conditions are actor effects carrying a status; toggling one fires PF1's hook, as it does. */
globalThis.Actor = class {
  isOwner = true;
  name = "Vigo";
  items = new Map();
  effects = [];
  flags = {};
  system = { attributes: { hp: { value: 5, max: 20 } }, traits: {} };
  constructor(uuid) {
    this.uuid = uuid;
    actors.set(uuid, this);
  }
  get statuses() { return new Set(this.effects.flatMap((e) => [...e.statuses])); }
  get appliedEffects() { return this.effects; }
  *allApplicableEffects() { yield* this.effects; }
  damage = 0;
  getActiveTokens() { return []; }
  getRollData() { return {}; }
  getDefenses() { return {}; }
  async applyDamage(n) { this.damage += n; }
  getFlag(scope, key) { return this.flags[key]; }
  async setFlag(scope, key, value) { this.flags[key] = structuredClone(value); }
  async unsetFlag(scope, key) { delete this.flags[key]; }
  async setCondition(id, state) {
    this.effects = this.effects.filter((e) => !e.statuses.has(id));
    if (state) this.effects.push({ id, statuses: new Set([id]), parent: this, active: true, flags: {}, getFlag() {} });
    fire("pf1.condition", this, id, state);
    fire("pf1ToggleActorCondition", this, id, state);
  }
};

const messages = new Map();
globalThis.ChatMessage = {
  getSpeaker: () => ({}),
  create: async (data) => {
    const msg = {
      ...structuredClone(data),
      id: `m${messages.size}`,
      getFlag: (scope, key) => msg.flags?.[scope]?.[key],
      update: async (changes) => { for (const [k, v] of Object.entries(changes)) setPath(msg, k, v); },
    };
    messages.set(msg.id, msg);
    return msg;
  },
};
const lastCard = () => [...messages.values()].at(-1);

const gm = {};
const socket = [];
globalThis.game = {
  user: gm,
  users: Object.assign([gm], { activeGM: gm }),
  modules: { get: () => null },
  settings: { get: (scope, key) => key === "healingStopsBleed", register() {} },
  i18n: { localize: (k) => k, format: (k, d) => `${k} ${Object.values(d).join(" ")}`, has: () => true },
  socket: { on: (channel, fn) => socket.push(fn), emit() {} },
  time: { worldTime: 0 },
  messages,
};
globalThis.ui = { notifications: { warn: assert.fail, error: assert.fail } };
globalThis.document = { body: { addEventListener() {} } };

const { setEnded } = await import("../src/scripts/card-toggle.mjs");
const burning = await import("../src/scripts/burning.mjs");
const bleed = await import("../src/scripts/bleed.mjs");
await import("../src/scripts/bleed-healing.mjs");
for (const fn of listeners.ready ?? []) try { fn(); } catch { /* unrelated startup */ }

let passed = 0;
async function test(name, fn) {
  fire("deleteCombat", {}); // drops the last test's open turn, which would deal its damage
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const CATCH = { id: "c", form: "catch", formula: "1d6", dc: 15, rounds: null, startTime: 0 };
const BURN = { id: "b", form: "burn", formula: "2d6", dc: 17, rounds: 3, startTime: 0 };
const ids = (actor) => burning.getStoredInstances(actor).map((i) => i.id).sort();

/** Start the actor's turn, then report its free save. */
async function freeSave(actor, success) {
  game.combat = { id: actor.uuid, started: true, round: 1, turn: 0, combatant: { actor, token: null }, combatants: [] };
  fire("updateCombat", game.combat, { turn: 0 }, {});
  await settle();
  const before = messages.size;
  for (const fn of socket) fn({ action: "burnSaveResult", actorUuid: actor.uuid, payload: { passed: success } });
  await settle();
  return messages.size - before;
}

await test("a made free save leaves the fire burning and offers Put Out", async () => {
  const actor = new Actor("Actor.a");
  await burning.writeStored(actor, [CATCH, BURN]);
  assert.equal(await freeSave(actor, true), 1);
  assert.deepEqual(ids(actor), ["b", "c"]);
  assert.deepEqual(lastCard().getFlag(ID, "cardToggle").ids, ["c"]);
  assert.match(lastCard().content, /pf1-dot-toggle/);
});

await test("a failed free save posts no card", async () => {
  const actor = new Actor("Actor.b");
  await burning.writeStored(actor, [CATCH]);
  assert.equal(await freeSave(actor, false), 0);
});

await test("Put Out, Undo and Put Out again restore the same fires", async () => {
  const actor = new Actor("Actor.c");
  await burning.writeStored(actor, [CATCH]);
  await freeSave(actor, true);
  const card = lastCard();
  const open = card.content;

  await setEnded(card, true);
  assert.deepEqual(ids(actor), []);
  assert.equal(actor.statuses.has("burning"), false);
  assert.match(card.content, /BLD\.Card\.Undo/);

  const cards = messages.size;
  await setEnded(card, false);
  await settle();
  assert.deepEqual(burning.getStoredInstances(actor), [CATCH]);
  assert.equal(actor.statuses.has("burning"), true);
  assert.equal(card.content, open);
  assert.equal(messages.size, cards, "relighting must not count as catching fire");

  await setEnded(card, true);
  assert.deepEqual(ids(actor), []);
});

await test("Undo never adds a second caught fire", async () => {
  const actor = new Actor("Actor.d");
  await burning.writeStored(actor, [CATCH]);
  await freeSave(actor, true);
  const card = lastCard();
  await setEnded(card, true);
  await burning.writeStored(actor, [{ ...CATCH, id: "new" }]);
  await setEnded(card, false);
  assert.deepEqual(ids(actor), ["new"]);
});

await test("putting out a fire already gone leaves nothing to undo", async () => {
  const actor = new Actor("Actor.e");
  await burning.writeStored(actor, [CATCH]);
  await freeSave(actor, true);
  await burning.writeStored(actor, []);
  await setEnded(lastCard(), true);
  assert.match(lastCard().content, /AlreadyOut/);
  assert.doesNotMatch(lastCard().content, /pf1-dot-toggle/);
});

/** One full turn: start, then the change that ends it. */
async function turn(actor) {
  game.combat = { id: actor.uuid + messages.size, started: true, round: 1, turn: 0, combatant: { actor, token: null }, combatants: [] };
  fire("updateCombat", game.combat, { turn: 0 }, {});
  await settle();
  game.combat = { ...game.combat, turn: 1, combatant: null };
  fire("updateCombat", game.combat, { turn: 1 }, {});
  await settle();
}

await test("a burn that runs out can be undone, with its last round", async () => {
  const actor = new Actor("Actor.g");
  await burning.writeStored(actor, [{ ...BURN, rounds: 1 }, { ...BURN, id: "b2", rounds: 3 }]);
  await turn(actor);
  assert.deepEqual(ids(actor), ["b2"]);
  const card = lastCard();
  assert.match(card.content, /BurnsOutSome[\s\S]*BLD\.Card\.Undo/);
  const closed = card.content;
  await setEnded(card, false);
  assert.deepEqual(burning.getStoredInstances(actor).map((i) => [i.id, i.rounds]), [["b2", 2], ["b", 1]]);
  await setEnded(card, true);
  assert.deepEqual(ids(actor), ["b2"]);
  assert.equal(card.content, closed);
});

await test("fire immunity stops the damage and keeps the fires", async () => {
  const actor = new Actor("Actor.h");
  actor.system.traits.di = { total: new Set(["fire"]) };
  await burning.writeStored(actor, [CATCH, BURN]);
  const [cards, hits] = [messages.size, actor.damage];
  await turn(actor);
  assert.deepEqual(burning.getStoredInstances(actor).map((i) => [i.id, i.rounds]), [["c", null], ["b", 2]]);
  assert.equal(actor.damage, hits);
  assert.equal(messages.size, cards);
});

await test("healing stops a bleed, and Undo brings it back beside a deep one", async () => {
  const actor = new Actor("Actor.f");
  const plain = { id: "p", formula: "1d4", kind: "hp" };
  const deep = { id: "d", formula: "2d6", kind: "hp", deep: { required: 20, received: 5 } };
  await bleed.writeEffects(actor, [plain, deep]);
  fire("pf1.damage.configure", actor, { value: -3 });
  fire("pf1ApplyDamage", actor, { value: -3 });
  await settle();
  assert.deepEqual(bleed.getStoredEffects(actor), [deep]);
  const card = lastCard();
  assert.match(card.content, /BLD\.Healing\.Stops[\s\S]*BLD\.Card\.Undo/);

  await setEnded(card, false);
  assert.deepEqual(bleed.getStoredEffects(actor), [deep, plain]);
  await setEnded(card, true);
  assert.deepEqual(bleed.getStoredEffects(actor), [deep]);
});

console.log(`\n${passed} passed`);
