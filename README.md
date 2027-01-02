# Three Houses Ranks for D&D 5th Edition

A Foundry VTT v14 module for the dnd5e system. It adds a **Talents** tab to
Character and NPC sheets (vehicles and groups are excluded).

## Features
- 11 talents, each ranked E, E+, D, D+, C, C+, B, B+, A, A+, S, S+.
- A pool of **unallocated XP**; the `+` button opens a confirm-to-commit
  allocation window. Committed points are locked in permanently.
- The Talents tab shows total talent XP: the current unallocated pool plus lifetime
  points invested across talents (including points in current progress bars).
  Manual pool changes affect this total; rank edits do not recalculate investment.
- A **Promote** button appears when a talent's progress bar is full (never automatic).
- **Strength** / **Weakness**: the next rank costs as if one rank lower / higher
  (minimum 1 point, maximum 20).
- **Budding Talent**: once 12 lifetime points (GM setting) are invested, it becomes a
  Strength. A trait change only affects *future* ranks, never the current bar.
- Each talent row shows: talent icon, name, Strength/Weakness icon, Budding icon, XP (`0/6`),
  `+`, rank icon and rank dropdown, laid out as 8 equal-width columns (long names wrap).
- In edit mode, click the Strength/Weakness icon slot to cycle Neutral/Strength/Weakness and
  the Budding slot to toggle Budding. The rank dropdown and XP pool are also edit-mode only.
- An **Earnable Skill** type for generic Feature items, selectable on the item's Details tab.
  The **Create Item** dialog also offers it directly (it creates a Feature of that type).
- The Features tab has an **Equipped Skills** section for up to five features, plus a
  separate **Personal Ability** slot. Drag a feature already on the actor into the desired
  area; use the X button to unequip it. A feature can occupy only one slot.
  An Earnable Skill's passive (transferred) effects are enabled and shown on the token
  only while it is equipped; unequipped skills, including newly earned ones, are disabled.
  Other features keep their effects' enabled state; only their icons are shown or hidden.
  A feature with no passive effect to show gets an icon-only effect with no changes while
  equipped. Effects not transferred to the actor are left alone. Avoid equipping features
  on the same actor from multiple clients at once.
- Configurable rank rewards: each talent and rank can grant up to eight Items.
  Link adjacent items to have the owner choose one of them instead.

## Rank rewards
As GM, open **Configure Settings > Module Settings > Rank Rewards**, select a talent,
and drag a world or compendium Item into an item cell. Each cell shows the item's
icon and name; click it to paste or edit a UUID using Foundry's Copy UUID command,
or clear the slot. Unavailable items are marked and retain their UUID for correction.
Dropping an item replaces that cell's value; save the settings to apply changes.
Every item in a row is granted. Click the link icon between two occupied cells to
join them into a group from which the owner chooses one; link the next cell to expand
a group. A row can have several groups, each prompting separately. In the prompt,
click the selected item's name to preview its sheet. Grants show a notification.
Bundles saved by earlier versions still grant all their items.
Empty rows grant nothing. Players must have permission to
view the source items and modify their actors. Any Item type can be selected; it is
copied as-is, without running dnd5e item advancement workflows.

Unlinked E rewards are granted on character or NPC creation; E choices wait until
an owner opens the sheet. Rewards are also checked on promotion, upward edit-mode rank
changes, and when an owner opens an actor sheet. This covers newly configured rewards
for ranks already reached. Opening a sheet is required for existing characters; saving
settings does not automatically modify all actors. Use **Claim rank rewards** on the
Talents tab to check all eligible ranks against the current table and restore missing
items. Previous choices are preserved while they remain in a group; otherwise,
the owner selects a new one. Items are matched by reward marker or
Foundry source UUID, not by name.

Choosing **Later** still grants the rank's other items. Lowering a rank
does not remove rewards. If a reward item is manually deleted, lowering and then
raising the talent past that rank makes the reward available again; an item still
on the actor is not duplicated. If only some of a rank's items were deleted, the
missing ones are restored without another choice. If a source is unavailable or an item cannot be
created, the rank remains unclaimed and an error is shown. Avoid claiming rewards
on the same actor from multiple clients at the same time.

## Rank costs
| E | E+ | D | D+ | C | C+ | B | B+ | A | A+ | S |
|---|----|---|----|---|----|---|----|---|----|---|
| 1 | 2  | 4 | 6  | 8 | 10 | 12| 14 | 16| 18 | 20 |

Existing S-rank talents that previously had no next-rank cost use their current
trait to determine the cost of advancing to S+.

## Images
Place your images in the folders below. Sizes are set in `styles/ranks.css` and keep each type's
ratio: talent icons 45x45, Strength/Weakness 94x94, Budding 174x158, rank 112x120.
- `assets/talents/<id>.png` (swords, lances, axes, bows, brawling, reason, faith, authority, armor, riding, flying)
- `assets/ranks/<file>.png` (`e`, `e-plus`, `d`, `d-plus`, `c`, `c-plus`, `b`, `b-plus`, `a`, `a-plus`, `s`, `s-plus`)

- `assets/traits/strength.png` and `assets/traits/weakness.png`
- `assets/budding/budding-0.png` to `budding-3.png` (0/3, 1/3, 2/3, 3/3 complete).
  The icon advances every third of the Budding threshold (every 4 points by default).

If you use another format, change `IMAGE_EXT` in `scripts/config.js`.

## Macro / module API
```js
const api = game.modules.get("three-houses-ranks").api;
api.meetsRank(actor, "riding", "C");   // true if Riding is C or higher
await api.addToPool(actor, 3);          // award 3 XP points
```
Hooks: `threeHousesRanks.rankChanged (actor, talentId, oldRank, newRank)` and
`threeHousesRanks.buddingCompleted (actor, talentId)`.

## Development
- `npm test` runs the progression and rank reward tests.
- Install by copying this folder to `Data/modules/three-houses-ranks` in Foundry.
- The sheet integration (`scripts/sheet-tab.js`) has not yet been tested inside Foundry;
  see the `VERIFY` comments there if the tab does not appear.
