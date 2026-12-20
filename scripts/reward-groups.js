// Existing rows contain strings; linked rewards are stored as arrays of UUIDs.
export function rewardGroups(row) {
  return row.map((entry) => Array.isArray(entry) ? entry : [entry]);
}

export function rewardSlots(row) {
  return rewardGroups(row).flatMap((group) =>
    group.map((uuid, index) => ({ uuid, linked: index < group.length - 1 }))
  );
}
