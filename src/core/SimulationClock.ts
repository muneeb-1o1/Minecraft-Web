export const DEFAULT_SIM_FIXED_DT = 0.05;
export const DEFAULT_SIM_MAX_SUBSTEPS = 4;
export const DEFAULT_SIM_MAX_FRAME_DT = 0.1;

export class SimulationClock {
  public readonly fixedDt: number;
  public readonly maxSubsteps: number;
  public readonly maxFrameDt: number;
  public accumulator: number = 0;
  public tickCount: number = 0;
  public simTime: number = 0;
  public alpha: number = 0;

  constructor(
    fixedDt: number = DEFAULT_SIM_FIXED_DT,
    maxSubsteps: number = DEFAULT_SIM_MAX_SUBSTEPS,
    maxFrameDt: number = DEFAULT_SIM_MAX_FRAME_DT
  ) {
    this.fixedDt = fixedDt;
    this.maxSubsteps = maxSubsteps;
    this.maxFrameDt = maxFrameDt;
  }

  public advance(rawDtSec: number, onTick: (fixedDt: number, tickIndex: number) => void): number {
    const dt = !Number.isFinite(rawDtSec) || rawDtSec <= 0
      ? 0
      : Math.min(rawDtSec, this.maxFrameDt);

    this.accumulator += dt;
    let steps = 0;

    while (this.accumulator >= this.fixedDt - 1e-9 && steps < this.maxSubsteps) {
      this.accumulator = Math.max(0, this.accumulator - this.fixedDt);
      this.tickCount++;
      this.simTime += this.fixedDt;
      onTick(this.fixedDt, this.tickCount);
      steps++;
    }

    if (this.accumulator >= this.fixedDt) {
      this.accumulator = this.fixedDt * 0.999;
    }

    this.alpha = Math.max(0, Math.min(1, this.accumulator / this.fixedDt));
    return steps;
  }

  public reset(resetCounters: boolean = false): void {
    this.accumulator = 0;
    this.alpha = 0;
    if (resetCounters) {
      this.tickCount = 0;
      this.simTime = 0;
    }
  }
}
