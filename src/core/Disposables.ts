export type EventTargetLike = {
  addEventListener: (type: string, listener: any, options?: any) => void;
  removeEventListener: (type: string, listener: any, options?: any) => void;
};

export type DisposableLike = (() => void) | { dispose: () => void };

/**
 * Tracks DOM/window event listeners, timers, and teardown callbacks
 * so subsystems can dispose cleanly across world restarts without leaks.
 */
export class DisposableBag {
  private readonly disposers: Array<() => void> = [];

  public get size(): number {
    return this.disposers.length;
  }

  public add(disposable: DisposableLike): () => void {
    const fn = typeof disposable === 'function'
      ? disposable
      : () => disposable.dispose();
    let active = true;
    const wrapped = () => {
      if (!active) return;
      active = false;
      fn();
    };
    this.disposers.push(wrapped);
    return wrapped;
  }

  public listen<T extends EventTargetLike>(
    target: T | null | undefined,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ): () => void {
    if (!target) return () => {};
    target.addEventListener(type, listener as any, options);
    return this.add(() => {
      try {
        target.removeEventListener(type, listener as any, options);
      } catch {
        // Ignore already-detached DOM targets
      }
    });
  }

  public timer(fn: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    let cleared = false;
    const handle = setTimeout(() => {
      if (cleared) return;
      cleared = true;
      fn();
    }, delayMs);
    this.add(() => {
      if (cleared) return;
      cleared = true;
      clearTimeout(handle);
    });
    return handle;
  }

  public interval(fn: () => void, intervalMs: number): ReturnType<typeof setInterval> {
    let cleared = false;
    const handle = setInterval(() => {
      if (cleared) return;
      fn();
    }, intervalMs);
    this.add(() => {
      if (cleared) return;
      cleared = true;
      clearInterval(handle);
    });
    return handle;
  }

  public dispose(): void {
    while (this.disposers.length > 0) {
      const fn = this.disposers.pop();
      try {
        fn?.();
      } catch {
        // Continue tearing down remaining resources
      }
    }
  }
}
