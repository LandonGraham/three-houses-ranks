// A string is always granted; { choice: [uuids] } is a linked group to pick one from.
// Arrays are bundles saved by older versions, whose items are all granted.
export function rewardUnits(row) {
  return row.flatMap((entry) => entry?.choice ? [entry.choice] : [entry].flat().map((uuid) => [uuid]));
}

export function rewardSlots(row) {
  return row.flatMap((entry) => entry?.choice
    ? entry.choice.map((uuid, index) => ({ uuid, linked: index < entry.choice.length - 1 }))
    : [entry].flat().map((uuid) => ({ uuid, linked: false })));
}
