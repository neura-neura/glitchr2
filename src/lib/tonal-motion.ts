import type { SpectralAudio, SpectralBand } from '@/types';
export interface TonalMotion { x:number; y:number; depth:number; rotation:number; detail:number; change:number; active:boolean }
const clamp=(n:number)=>Number.isFinite(n)?Math.max(0,Math.min(1,n)):0;
const coordinate=(b:SpectralBand)=> b.pitchHz > 0 && b.confidence >= .3
  ? (clamp(b.pitch)*2-1)*clamp(b.energy)*clamp(b.confidence) : 0;
/** Stable tonal coordinates: amplitude scales distance; pitch selects direction. */
export class TonalMotionTracker {
  private time:number|null=null;
  private state:TonalMotion={x:0,y:0,depth:0,rotation:0,detail:0,change:0,active:false};
  sample(now:number,spectral?:SpectralAudio):TonalMotion {
    const low=spectral?.low,mid=spectral?.mid,high=spectral?.high;
    const target:TonalMotion={
      x:low?coordinate(low):0,
      y:mid?coordinate(mid):0,
      depth:low?clamp(low.energy):0,
      rotation:mid?coordinate(mid)*Math.PI*.55:0,
      detail:high?coordinate(high):0,
      change:spectral?Math.max(...[spectral.low,spectral.mid,spectral.high].map(b=>clamp(b.change)*clamp(b.energy))):0,
      active:!!spectral,
    };
    const dt=this.time===null?Infinity:Math.max(0,now-this.time);this.time=now;
    const smoothing=1-Math.exp(-dt/.09);
    for(const key of ['x','y','depth','rotation','detail','change'] as const)this.state[key]+=(target[key]-this.state[key])*smoothing;
    this.state.active=target.active;
    return {...this.state};
  }
}
