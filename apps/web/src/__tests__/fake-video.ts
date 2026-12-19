/** The parts of `HTMLVideoElement` the frame clock uses; jsdom plays nothing. */
export class FakeVideo extends EventTarget {
  paused = true;
  playbackRate = 1;
  readonly seeks: number[] = [];
  private time = 0;
  private callbacks = new Map<number, (now: number, metadata: { mediaTime: number }) => void>();
  private nextId = 1;

  constructor(options: { frameCallbacks?: boolean } = {}) {
    super();
    if (options.frameCallbacks === false) return;
    Object.assign(this, {
      requestVideoFrameCallback: (callback: (now: number, metadata: { mediaTime: number }) => void) => {
        const id = this.nextId++;
        this.callbacks.set(id, callback);
        return id;
      },
      cancelVideoFrameCallback: (id: number) => this.callbacks.delete(id),
    });
  }

  get element(): HTMLVideoElement {
    return this as unknown as HTMLVideoElement;
  }

  get currentTime() {
    return this.time;
  }

  set currentTime(value: number) {
    this.seeks.push(value);
    this.time = value;
  }

  /** The browser shows the frame that starts at `mediaTime`. */
  present(mediaTime: number) {
    const pending = [...this.callbacks.values()];
    this.callbacks.clear();
    for (const callback of pending) callback(0, { mediaTime });
  }

  /** A `timeupdate` at `time`, with no seek. */
  tick(time: number) {
    this.time = time;
    this.dispatchEvent(new Event("timeupdate"));
  }

  play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
}
