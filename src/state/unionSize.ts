/** How many distinct values the sets hold together — without copying them
 *  into one: each value counts in the first set that holds it. */
export function unionSize(...sets: readonly ReadonlySet<string>[]): number {
  let count = 0;
  sets.forEach((set, i) => {
    for (const value of set) {
      let earlier = false;
      for (let j = 0; j < i && !earlier; j++) earlier = sets[j].has(value);
      if (!earlier) count++;
    }
  });
  return count;
}
