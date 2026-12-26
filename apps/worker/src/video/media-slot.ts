/**
 * One FFmpeg job at a time in this process. The container has 1.5 CPUs and 2 GB (CONTEXT), which is
 * one encode: a review video and a preview at once would each take twice as long, or run out of memory.
 */
export interface MediaSlot {
  /** Somebody has the slot, or is waiting for it. */
  readonly isTaken: () => boolean;
  /** Runs `work` once everyone who asked before is done. */
  readonly run: <T>(work: () => Promise<T>) => Promise<T>;
}

export function createMediaSlot(): MediaSlot {
  let asked = 0;
  let last: Promise<void> = Promise.resolve();
  return {
    isTaken: () => asked > 0,
    async run(work) {
      asked++;
      const before = last;
      let done!: () => void;
      last = new Promise((resolve) => (done = resolve));
      await before;
      try {
        return await work();
      } finally {
        asked--;
        done();
      }
    },
  };
}
