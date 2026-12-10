import {describe,it,expect} from 'vitest';
import {TonalMotionTracker} from './tonal-motion';
import type {SpectralAudio} from '@/types';
const band=(pitch=.5,energy=.5)=>({pitch,energy,pitchHz:100,confidence:1,change:0});
const signal=(pitch=.5):SpectralAudio=>({low:band(pitch),mid:band(),high:band()});
describe('tonal 3D motion',()=>{
 it('holds sustained notes still regardless of elapsed time',()=>{const t=new TonalMotionTracker();const first=t.sample(0,signal(.2));expect(t.sample(10,signal(.2))).toEqual(first);});
 it('changes bass direction with note even at equal loudness',()=>{const a=new TonalMotionTracker().sample(0,signal(.2)),b=new TonalMotionTracker().sample(0,signal(.8));expect(a.x).toBeLessThan(0);expect(b.x).toBeGreaterThan(0);expect(a.depth).toBe(b.depth);expect(a.rotation).toBe(b.rotation);});
 it('maps midrange and treble independently',()=>{const s=signal();s.mid=band(.8);s.high=band(.2);const m=new TonalMotionTracker().sample(0,s);expect(m.y).toBeGreaterThan(0);expect(m.rotation).toBeGreaterThan(0);expect(m.detail).toBeLessThan(0);expect(m.x).toBe(0);});
 it('avoids tonal drift on silence or uncertain noise',()=>{const s=signal(.9);s.low.confidence=0;s.mid.energy=0;s.high.energy=0;const m=new TonalMotionTracker().sample(0,s);expect(m.x).toBe(0);expect(m.y).toBe(0);expect(m.detail).toBe(0);});
 it('smooths note changes equally at different fps',()=>{const a=new TonalMotionTracker(),b=new TonalMotionTracker();a.sample(0,signal(.2));b.sample(0,signal(.2));for(let i=1;i<=30;i++)a.sample(i/30,signal(.8));for(let i=1;i<=60;i++)b.sample(i/60,signal(.8));expect(a.sample(1,signal(.8)).x).toBeCloseTo(b.sample(1,signal(.8)).x,10);});
});
