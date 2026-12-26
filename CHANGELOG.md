# Changelog

<!--
  Release process: before tagging v<x.y.z>, rename the "Unreleased" heading
  below to "## [<x.y.z>] - <YYYY-MM-DD>". The release workflow extracts the
  section whose heading matches the pushed tag and uses it as the GitHub
  release body. If no matching section exists, the release fails.
-->

## [Unreleased]

### Fixed
- **The burning save and extinguish buttons count their Reflex save again.** On PF1 v12 the save was rolled and its result ignored.

### Changed
- **A made burning save no longer puts the fire out by itself.** The free save now posts the same card as Extinguish, with a **Put out** button. Untested in Foundry.
- **A burn running out can be undone** from its card, and becoming immune to fire no longer deletes the fires already burning: they deal nothing while the immunity lasts. Untested in Foundry.
- **Put out and "healing stops bleed" can be undone.** **Undo** on the card brings back exactly what was removed, and the card can then end it again. Untested in Foundry.
- **Requires Foundry v14 and PF1 v12.** Use an earlier release on Foundry v13.
- **Burning uses PF1's own condition.** PF1 v12 has a Burning condition with an icon and no rules, so this module no longer adds one. Its damage and saves are unchanged.
- **Energy resistance on items counts against burning.** PF1 v12 adds an equipped or active item's resistance to the creature's own.
- **Burning comes in two forms.** *Catching fire* is what you get with no configuration (the token HUD, the sheet, a bare `@Burning`, the API with no options): 1d6 the moment it lands, a free DC 15 Reflex save at the start of each turn, 1d6 each round until put out. A *burn* is what you get by giving any of damage, duration or DC (`@Burning[damage=2d6;duration=1d4;dc=17]`, the API, astora-mod's Buff Delivery): its own damage, a set number of rounds or until put out, nothing on landing, and no free save.
- **Burning damage lands at the end of the creature's turn**, not on a failed save. A fire that lands partway through a turn first burns at the end of the next one.
- **Burning stacks like bleed.** Every fire stays on the creature under one condition; only the fiercest deals damage each round (highest average among rolled fires, or a higher fixed amount); a save puts out only the fires it beats; each burn counts its own rounds. Catching fire again deals its 1d6 again but never adds a second caught fire.
- **Burning from a buff is a burn that ends with the buff.** It deals nothing on switch-on, and no save touches it.
- **`@Burning[dc=18]` is now a burn** (1d6, DC 18, until put out) rather than catching fire at a higher DC.
- **Advancing the clock simulates burning** instead of blocking. Each round the creature makes its free save, spends the round on Extinguish, then takes the round's damage; the warning shows the damage and when the flames went out.
- **The right-click duration on the sheet's burning condition is disabled.** A timer on the shared condition would end every fire at once.
- **Damage Over Time instances are deleted from their tab.** Each instance's tab carries a trash icon, which asks for confirmation as before; the *Delete instance* link at the bottom of the panel is gone.
- **The Damage Over Time section keeps its place on the Advanced tab.** Sections added by modules sharing the same sheet kit now sort alphabetically below Script Calls, instead of in whichever order their render hooks finished — which could change every time the sheet redrew.
- **Compatible with astora-mod's grouped initiative.** A group's turn starts by stepping the tracker through each member, which used to read as a string of ordinary turn changes: members took their turn-end damage over time, and their unrolled burning saves were finalized, while the group's turn was still starting. Now each member still gets its start-of-turn bleed, burning save and damage over time, but its turn end waits for the group's. A tracker reorder that keeps the same combatant current no longer ticks bleed or burning a second time. Without astora-mod nothing changes.
- **Healing that an effect refuses no longer stops bleeding.** pf1-critical-effects' healing
  suppression (`noHealing` / `noMagicalHealing` / `noNaturalHealing`) turns a heal away before it
  lands; a cure spell a poison refused hasn't treated the wound, so the bleed stays. Unchanged with
  that module absent.
- **A time jump's preview leaves refused healing out of the walk.** Damage and healing interleave
  against a running hit point total, so healing that won't happen doesn't just overstate the total —
  it moves the round the creature crosses zero. Both the final hit points and the death round now
  match what will actually be applied.
- **Healing over time carries its source item into `applyDamage`**, so suppression can tell an
  extraordinary regeneration from a supernatural one instead of treating every DoT heal as
  unclassifiable. A troll keeps regenerating under a magic-only block.
- The **Damage Over Time** section is hidden on items with no instances. Tick it under **Optional Sections** on the Advanced tab to show it (shared sheet kit 1.8.0).

### Added

- **Save Against.** A damage over time save can say what it is against (poison, fire, ...), so
  bonuses against it apply; needs PF1 Roll Requests and a module that provides the categories
  (astora-mod). Burning's saves count as against fire.
- **Damage over time on the source's turn.** Two new **Applies On** choices, *Source's turn start* and *Source's turn end*, tick on the turn of the creature that gave the effect: an aura's owner (PF1 Auras) or a Buff Delivery caster. Everyone carrying it is hit at once with one roll, on one card; with a save, one damage card targets them all. Falls back to the carrier's own turn when the source isn't in the combat.
- **Damage over time can carry a saving throw.** A new **Save** row on damage instances takes Fortitude, Reflex or Will, a DC (a formula, with a live preview), and whether a made save halves or negates the damage. An instance with a save no longer lands on its own: on the tick it posts a normal PF1 damage card, with the creature as its target, PF1's **Apply** and **Apply Half** buttons (no Apply Half when the save negates) and the save button, so it is applied like any spell's damage and **PF1 Roll Requests** picks up its save. **Counts As** and **Ignores** are hidden while a save is set. When time passes outside combat, the save is rolled for each tick without the dialog.
- **Extinguish.** Every burning card carries an Extinguish button: a full-round action, Reflex +4, rolled as a normal Reflex save (dialog, chat card, dice), once per turn on the creature's own turn (any time out of combat). A card then lists the fires the roll beats, with a **Put out** button that removes them; nothing goes out until it's clicked. With astora-mod's Action Tracker it asks first when the full-round action is gone, and spends it once the roll lands.
- **Burning tooltip.** Hovering the burning condition on the sheet or token HUD lists each fire.
- **`describe()` on the burning API**, listing each fire as plain data.
- **Chat cards can be kept to the creature's owners.** A new world setting, **Owners-only chat cards**, whispers every bleed, burning, and damage over time card (the burning Reflex save card included) to the creature's owners and the GM instead of posting it to everyone. Off by default, so nothing changes until it's switched on.
- **Damage over time can fire on any interval, not just every round.** A new **Every** control above *Applies On* takes a count and a unit — rounds, minutes, hours or days. Left alone it's every round, exactly as before.
  - **The count takes a formula.** `@item.level` scales a schedule the way it scales damage, with the same live preview as the damage field. Dice aren't supported, since a schedule that rerolls its own spacing isn't useful; anything unusable falls back to one round rather than leaving the instance unable to fire.
  - **The interval and *Applies On* answer different questions.** The interval picks which round fires, *Applies On* picks where in that round — "every 1 minute, at turn end" is the carrier's turn end, once every ten rounds.
  - **It counts from when the effect started.** A buff records the moment it was switched on, so an hourly tick on a buff switched on at 12:20 fires at 13:20. An equipped weapon or a feat records nothing, so those count from the world clock and land on the hour. The first tick is a full interval in either way; **Also when it goes live** is still there for an opening hit.
  - **Hours and days resolve when time passes, not in the tracker.** An hour is 600 rounds and a day is 14,400, so neither comes round in a real fight; they're resolved by the time-advance walk, which needs **astora-mod** installed. Rounds and short minute intervals work in combat as before.
  - **The time-advance simulation now steps tick to tick rather than round by round**, so a daily instance gets its seven ticks across a week instead of exhausting the simulation ceiling inside the first half hour. Where everything fires every round — bleed always does — nothing about the walk changes.
  - `pf1DamageOverTime.schedule(item)` reports what each instance is scheduled to do: interval in rounds, what it counts from, when it next comes due, and whether it's due now.
- **Damage over time resolves across a time jump.** Every engine here runs on the combat tracker, so outside combat none of them tick — advance the clock ten minutes and a bleeding creature bleeds none of it. With **astora-mod** installed, moving the world clock now walks the elapsed rounds and applies what they would have done.
  - **You are warned before it happens, and the warning is the result.** Any actor with a live instance is listed before the clock moves: what it takes, what it heals, the components those came from, the final hit points, and the round it drops below 0 if it does. The advance blocks until answered and cancelling moves nothing. What the dialog shows is what gets applied — nothing is re-rolled after the click.
  - **Damage and healing interleave against a running hit point total**, rather than being summed separately. Fast healing caps at maximum, and the round someone crosses zero depends on the two alternating — a creature taking 2 a round while healing 1 dies on round 5 from 5 hit points, not round 3.
  - **Reduction is applied per round**, matching what those rounds would have done in combat rather than reducing the total once. Beyond fidelity this is a real difference in the arithmetic: `max(0, 2d6 − 5)` averages 2.28 rather than 2, because rounds rolling under the resistance clamp at zero instead of going negative.
  - **Instances stop when their own effect would have expired**, so a 2-minute damage over time across a 10-minute jump ticks for 2 minutes.
  - **One `applyDamage` per instance and one GM-only card for the whole advance**, however many rounds elapsed. Long advances stop calculating at a configurable ceiling, and the walk exits as soon as every instance has expired, the actor has dropped, or they are back at full with nothing hurting them.
  - **Healing alone never raises the dialog.** It is shown when the dialog is already open for some other reason; fast healing topping someone up is not worth interrupting a time change for.
  - **Burning is deliberately not simulated** and raises a blocking warning instead. It *could* run headless — a save-less burning already deals its 1d6 without a click — but the Reflex save puts the fire *out*, so rolling it unattended would decide how long the creature burned.
  - **Bleed is resolved too**, keeping its own rules across the jump: the highest result of each kind per round, no damage reduction, temporary hit points consumed first. Ability damage and drain are totalled alongside hit point loss and applied in a single write. Bleed has no duration, so it runs until the creature drops or the advance ends.
  - Warning lines separate the totals from the resulting hit points with a colon rather than a dash:
    an actor driven below zero prints a leading minus, and the dash landed straight against it.
  - The in-combat tick is untouched; this is a separate walk that shares the module's rolling, bleed and damage-reduction code rather than changing it.
- **Healing stops bleeding.** Restoring a bleeding creature's hit points now ends its ordinary bleeding automatically — the other half of *"stopped with a DC 15 Heal check or through the application of any magical healing"* — with a short chat card and the condition coming off behind it. Cure spells, potions, channelled energy, the Apply Healing button, other modules' automation: all of it counts. World setting **Healing stops bleed**, on by default.
  - **Hand-edited hit points deliberately don't count.** Typing into the sheet's HP field or the token's health bar leaves the bleeding alone, because a GM correcting a number is book-keeping rather than treatment. This is an exact distinction rather than a heuristic: every genuine healing effect reaches the actor through `ActorPF#applyDamage()`, while the sheet writes the actor directly and the health bar goes through `modifyTokenAttribute()`, neither of which touches that path.
  - **Decided before the write, not after it.** Whether the application will actually restore hit points is worked out from its own options at the moment it happens, so there is no window between the heal and the clear for anything to race, and none of the system's arithmetic is duplicated — only the three cases where it moves no hit points at all (nonlethal-only healing, Wounds & Vigor wound healing, and a creature already at full).
  - **Deep bleeds and buff-supplied bleed are untouched**, both by construction: a deep wound closes only through dedicated healing, and a buff's bleed isn't stored anywhere to remove. Ordinary hit point *and* ability damage/drain bleeds all stop together.
- **Damage over time on any item.** A new **Damage Over Time** section on the Advanced tab of every item sheet configures any number of recurring damage or healing instances. While the item is live on an actor — a buff switched on, a weapon equipped, a feature simply present — each instance rolls its formula at a chosen turn boundary and applies the result to the carrying creature. This is independent of bleed and burning in every respect; a buff can carry all three.
  - **Damage is real damage.** Each instance has a formula and a damage type, picked with the system's own damage-type selector — the same one an action's damage parts use — and what it rolls is run through the target's **damage reduction, energy resistance, hardness, immunity and vulnerability** using PF1's own apply-damage machinery rather than a private reimplementation.
  - **"Counts As" chips** let an instance penetrate reduction that requires a material or alignment. With no weapon behind it a DoT is material-less and non-magic, so DR 5/magic would otherwise absorb a 1d6 slashing tick whole; tick **Magic** (or silver, cold iron, adamantine, epic, or an alignment) and it gets through. Adamantine ignores hardness of 20 or less, exactly as it does for a weapon. The chips are shown **only when a physical damage type is selected**, since damage reduction never touches anything else — even DR/— leaves an acid tick alone — and any already ticked stop counting while the type isn't physical, returning when it is. Leaving the damage type blank makes the instance untyped, which bypasses reduction entirely: the escape hatch for effects that shouldn't be defended against at all.
  - **Ignores → Hardness** is offered on every damage instance, physical or not, because hardness is unlike DR: objects and constructs reduce damage of any type by it, energy included.
  - **Animated, damage-typed dice.** Instances roll real dice through Dice So Nice, coloured by damage type where DSN is configured for it, so a `1d6` acid instance rolls a visibly acid d6 for everyone at the table.
  - **Healing** is the same control set with the type and bypass options removed, because nothing resists healing. It respects maximum hit points and the world's dual-healing setting like any other healing.
  - **Three timings.** *Turn start* and *turn end* fire on the carrier's own turn. *Initiative count* fires once per round at the point in the order the buff was switched on at, reusing the initiative PF1 already stamps on a buff's effect for duration purposes — and quietly falls back to turn start where there is no count to use, which is everything that isn't a buff activated mid-combat.
  - **Optionally fires the moment it goes live** — a per-instance checkbox, off by default, for effects that should bite on contact rather than waiting for the next boundary. Unlike the scheduled timings this one works out of combat too.
  - **Several instances on one item are applied together.** Everything sharing a timing resolves as a single damage application, so the target's DR is consumed once across all of it, the way an attack's several damage parts are — not once per instance.
  - **Instances are laid out as tabs** — one per instance plus a "+" to add another, captioned by the instance's name and updating live as it's typed — mirroring astora-mod's Buff Delivery section, since the two sit together on the same Advanced tab and should behave alike. A disabled instance's tab goes italic and greyed rather than vanishing. The open tab survives the sheet re-rendering and is never written to the document.
  - **One chat card per creature per tick**, listing every instance with its formula and roll, then what actually landed and what the target's defences absorbed, so a reduced number never reads as a miscalculation.
  - **Composes with Nevela's Automation Suite for free.** Because application goes through the system's own damage pipeline rather than around it, temporary hit point pools, damage absorption, fortification and on-struck reactive triggers all apply to these ticks with no integration code on either side.
  - API on `pf1DamageOverTime` (also `game.modules.get("pf1-bleed-effects").api.dot`): `list()`, `isLive()`, and `trigger()` for firing a timing on demand from a macro.
- **Bleed and burning can be configured on a buff.** A buff that lists `Bleed` or `Burning` under its Conditions gains a damage field for it on the sheet, directly beneath the Conditions row. The buff already governs the condition's whole lifetime — switch it on and the creature bleeds or burns, switch it off and it stops — so the amount was the only thing missing. Leaving the field blank keeps the vanilla inert marker.
  - **Derived, never stored.** A buff's bleed is synthesized from its configuration each time the effect list is read, rather than written to the actor when the buff activates. It therefore cannot outlive its buff, be orphaned by a duration expiring, be removed by `clear()`, or be clicked off independently — and there is nothing to reconcile if a buff is deleted mid-combat. It meets ordinary bleed only in the tick engine's highest-of-each-type grouping, which already knew how to handle overlap.
  - **Formulas resolve against the buff, every round**, so `@item.level` scales with the buff's level. Actor references are the bleeding creature's; unlike `@Bleed` there is no inflicting actor to lock them to, so anything caster-derived must be baked into the buff when it is handed out.
  - **Burning damage is now configurable — but only from a buff.** `@Burning` and the API stay a flat 1d6 deliberately. Burning still doesn't stack: where several sources are present the most recently started one governs the damage, ties (same round) going to the buff.
  - Bleed tooltips name the buff each effect came from, on every surface — the sheet's Buffs tab, the token HUD, and Little Helper's display — since that is the one bleed clicking the condition off will not stop.
  - `list()` and `describe()` now include buff-supplied bleed, tagged with its `source`; the new `listStored()` returns only what `clear()` can act on.
- **Wounds that outlive their buff, and wounds that can't be tended yet.** A buff's bleed can be set to *persist after* rather than end with it — inflicted once on activation, and still there when the cause is gone, because removing an arrow is not the same as closing the hole it made. Such a bleed is stored like any other and can carry a Deep Bleed threshold.
  - **Blocks healing while active**: a deep wound can be gated on the buff that caused it, refusing dedicated healing entirely until that buff is switched off or removed. Pulling the arrow out doesn't heal the wound — it makes it treatable.
  - Blocked wounds are **listed, not hidden**: pf1-critical-effects' allocation dialog shows them greyed with the reason (requires its matching update), and every bleed tooltip carries the same note. Healing that silently goes nowhere is indistinguishable from a bug.
  - A blocker that has been deleted — or that can't be confirmed for any reason — resolves to *unblocked*. Every failure direction here is chosen so nobody ends up with a wound that can never be closed.
  - `apply(ref, { deepRequired, blockedBy })` on the API takes an item, its id, or its uuid; `describe()` reports the blocker's name.
- **Deep Bleed** (homebrew, off by default, requires **pf1-critical-effects**). A bleed can be inflicted as a deep wound: removing the bleed condition does not stop it, and it closes only once a set number of hit points of *dedicated healing* have been spent on it — healing that would otherwise have gone to the character's hit points. Set the threshold with `@Bleed[2d6;deep=20]`, the **Healing to Close** field in the manual-application dialog, or `deepRequired` on the API.
  - Implemented as a **provider** registered with pf1-critical-effects' dedicated-healing system, so a bleed (which lives in an actor flag, not an item) sits in the same allocation dialog as a broken arm. Neither module knows anything about the other's storage.
  - **No Heal check.** Unlike the injury buffs dedicated healing was built for, a deep bleed absorbs healing from the moment it is inflicted, so it needs no treatment step and no entry point to trigger one.
  - **Each deep bleed is its own wound** — separate threshold, separate running total, separate row in the allocation dialog. The tick engine still applies only the highest roll of each kind per round, so two deep hit point bleeds cost double to close while dealing the damage of one.
  - Clicking the condition off no longer takes: it is re-marked and a notice reports the healing still owed. `clear(ref, { force: true })` is the GM override. Ordinary bleeds on the same creature still clear normally.
  - The outstanding amount is shown on **every** bleed tooltip surface — the sheet's Buffs tab, the token HUD, and Little Helper's active-buff display — since that number is the only thing that will close the wound.
  - Turning the setting off stops new deep bleeds but leaves existing ones payable, rather than stranding a wound nobody can close.
- `kindLabel` added to the module API, and `describe()` now reports each effect's `deep` progress (`{ required, received, remaining }`).

### Changed
- **Catching fire now deals its 1d6 however the fire was lit.** The opening burst was previously exclusive to `@Burning` and the API; applying the burning condition by hand — token HUD, sheet — set the creature alight but cost it nothing until its next turn, and a buff supplying `Burning` did the same. Every path that turns the condition on now ignites, including conditions arriving from another module.
  - **A buff ignites with its own formula**, so a fire built fiercer than the standard one hits as hard on ignition as it does each round afterwards. This is per switch-on: toggling a burning buff off and back on sets the creature alight again.
  - **Fire-immune creatures take nothing and keep the marker.** Unlike `apply()`, which declines to light them at all, by this point the condition is already on — and a buff-supplied one can't be removed from here regardless, since PF1 can only clear condition effects living directly on the actor. The turn-start tick already clears burning off immune creatures, so the marker resolves itself.
- **The Deep Bleed setting is now "Astora Homebrew rules"** — one switch for everything in this module that isn't RAW, matching the identically-named setting in pf1-critical-effects. Deep Bleed is currently the only thing behind it; anything non-RAW added later joins it there. The stored setting key is unchanged, so existing worlds keep whatever they had.
  - **It is always visible now.** Previously it was hidden unless pf1-critical-effects was active, on the grounds that a setting doing nothing is worse than no setting — true of a switch governing one rule that needed that module, wrong for one standing for the module's homebrew as a whole and meant to be found in the same place, saying the same thing, in both modules.
  - **Both modules' switches must agree** for a deep bleed to be inflicted. pf1-critical-effects' dedicated healing is the mechanism the rule rests on, so with its homebrew off a deep bleed would be a wound nothing in the game could close. Turning on only one of the two now warns the GM at startup rather than silently downgrading every deep bleed to an ordinary one.

### Fixed
- **Bleed and burning from a buff show their actual damage.** The start-of-turn burning card and the condition tooltips printed the buff's formula as written (`@sourceInfo.damage`) instead of the value it stands for (`1d6`). The damage dealt was already right.
- **Adding or changing an entry in a sheet section no longer jumps the sheet back to the top of
  the tab.** Sections from the shared sheet kit now restore the scroll position once they have
  drawn.
- **Switching on a buff that supplies the bleed condition popped the manual-application dialog.** A buff's condition lives on an Active Effect attached to the *item*, but its creation bubbles up to the actor, so PF1 reports the condition as having been toggled on exactly as a hand-application does. Anything typed into that dialog was then written to the actor and outlived the buff that prompted it. Conditions arriving from an item are now skipped.
- **A buff's bleed condition ending could wipe unrelated bleeds.** The same bubbling fires a toggle-*off* when the buff's effect is deleted, and the handler cleared everything stored on the actor without asking where the toggle came from.
- **Stored bleed could be lost when a buff supplying the condition ended.** The condition marker was created or dropped based on `actor.statuses`, which a buff satisfies on its own — so while one was running the module never created a marker of its own, and the moment the buff ended the condition vanished with it. The next turn's tick read the missing marker as "cleared by hand" and deleted the bleeds. The marker is now tracked as an actor-level effect specifically, independent of anything a buff contributes.
- **Deep Bleed setting never appeared**, even with pf1-critical-effects installed and active. Its visibility was gated on that module's API surface, which is published from *its* `init` hook — and init listeners fire in module load order, which puts `pf1-bleed-effects` first alphabetically. The probe therefore always reported absent. Visibility now tests module activeness, which is known from world data before any module script runs; the API probe is kept for the `ready`-time provider registration, where load order no longer matters. A module that is active but exposes no dedicated-healing API (a version mismatch) now warns the GM instead of failing silently.
- **Burning condition** — recurring 1d6 fire damage with a turn-start Reflex save (default DC 15) to put it out. A successful save extinguishes with no damage; a failure deals the 1d6 and burning persists; a turn that ends with the save unrolled applies the 1d6 automatically.
- Save prompt auto-detects **PF1 Roll Requests** (targeted request card) and otherwise posts a self-contained Reflex-save button card.
- **Reflex save vs. burning** setting to disable the save entirely — when off, burning creatures automatically take 1d6 fire at the end of each of their turns with no save prompt.
- **Per-burning save opt-out** via `@Burning[nosave]` (or `save=false`) and `apply(ref, { save: false })`, for fires that can't simply be rolled out. Behaves exactly as a save that was never rolled: the 1d6 lands automatically at the end of each of the creature's turns. The world setting remains a master switch over both.
- **Burning supplied by a buff** (`Burning` in a buff's Conditions list) is now automatically saveless, and ends with the buff. A buff attaches its condition to an Active Effect on the *item*, and PF1's `setConditions` only removes condition effects living directly on the actor — so a successful save previously announced that the fire was out while the creature kept burning and got re-prompted every turn. Detected the same way PF1's own sheet marks a condition "inherited" (`appliedEffects` whose parent is an Item).
- **Burning damage now respects fire resistance and vulnerability.** Each 1d6 is increased by 50% against creatures vulnerable to fire, then reduced by the target's highest applicable fire resistance (resistances of the same type don't stack, so the largest applies rather than the sum). Damage fully soaked by resistance leaves the creature burning but unharmed. Chat cards show the mitigation so a reduced number doesn't read as a bug. Controlled by the new **Burning respects fire resistance** world setting, on by default; free-text energy-resistance entries are not parsed.
- `@Burning`, `@Burning[dc=18]`, and `@Burning{Label}` text enrichers.
- Burning API under `pf1BurningEffects` / `game.modules.get("pf1-bleed-effects").api.burning` (`apply`, `clear`, `isBurning`).
- Coexists with Nevela's Automation Suite: defers to its `burning` condition when present, otherwise registers its own.

### Fixed
- A successful save that couldn't actually extinguish the fire (a buff supplying the condition switched on after the prompt was posted) no longer reports it as put out — the card now says the flames are being sustained and keep burning.
- **Fire immunity was never actually detected.** The check read `traits.di.value` as an array, but PF1 v11 turned that into a deprecated getter returning a `Set` — so `.includes()` silently resolved to `undefined` and every creature was treated as non-immune. Now reads `traits.di.total`. Immune creatures can no longer be set alight at all (previously the condition was applied and then cleared on the next turn tick).

### Changed
- All user-facing text (settings, notifications, dialogs, chat cards, enricher labels, tooltips) is now localizable via `game.i18n` (English `lang/en.json` included).

### Removed
- **The *Reflex save vs. burning* world setting**, `@Burning[nosave]`, and `apply(…, { save: false })`. A burn covers burning with no free save.

## [0.9.2] - 2026-06-28

### Added
- Prompt for manual entry of bleed effects.

## [0.9.1] - 2026-06-28

### Added
- Automated GitHub Actions release workflow.

## [0.9.0] - 2026-06-28

### Added
- Initial release.
