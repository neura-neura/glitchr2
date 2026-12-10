import type { SpectralAudio } from '@/types';
import { AudioMotionEnvelope } from './audio-motion';
export interface MusicalTremor { x:number; y:number; rotation:number; energy:number }
const clamp=(n:number)=>Number.isFinite(n)?Math.min(1,Math.max(0,n)):0;
/** Bounded, zero-mean vibration driven by three band energies and pitches. */
export class MusicTremor {
  private previous:number|null=null;
  private phases=[0,0,0];
  private envelopes=[new AudioMotionEnvelope(),new AudioMotionEnvelope(),new AudioMotionEnvelope()];
  sample(now:number,spectral?:SpectralAudio,fallback=0):MusicalTremor {
    const dt=this.previous===null?0:Math.max(0,now-this.previous);this.previous=now;
    const bands=spectral?[spectral.low,spectral.mid,spectral.high]:undefined;
    const waves=this.phases.map((phase,i)=>{
      const band=bands?.[i];
      const energy=this.envelopes[i].sample(now,band?.energy??(i===0?fallback:0));
      const pitch=band&&band.confidence>=.3&&band.pitchHz>0?clamp(band.pitch):.5;
      const frequency=[4,8,12][i]+pitch*[4,4,6][i];
      this.phases[i]=(phase+dt*frequency*Math.PI*2)%(Math.PI*2);
      const boost=1+clamp(band?.change??0)*.8;
      return {amplitude:energy*boost,wave:Math.sin(this.phases[i])};
    });
    const [low,mid,high]=waves;
    return {
      x:(low.wave*low.amplitude*.12+high.wave*high.amplitude*.045),
      y:(mid.wave*mid.amplitude*.1-low.wave*low.amplitude*.055),
      rotation:(mid.wave*mid.amplitude*.09+high.wave*high.amplitude*.04),
      energy:clamp(Math.max(...waves.map(w=>w.amplitude))),
    };
  }
}
