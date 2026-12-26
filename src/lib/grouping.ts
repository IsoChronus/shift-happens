/** Preserve both the first occurrence of a key and the order of its rows. */
export function appendToGroup<K, V>(groups: Map<K, V[]>, key: K, row: V) {
  const group = groups.get(key);
  if (group) group.push(row);
  else groups.set(key, [row]);
}

/** Map.groupBy is newer than the desktop's ES2022 target. */
export function groupBy<T, K>(rows: Iterable<T>, keyOf: (row: T) => K) {
  const groups = new Map<K, T[]>();
  for (const row of rows) appendToGroup(groups, keyOf(row), row);
  return groups;
}
