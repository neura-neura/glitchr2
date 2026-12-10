import {describe,it,expect} from 'vitest';
import {MusicTremor} from './music-tremor';
const band=(energy:number,pitch=.5)=>({energy,pitch,pitchHz:100,confidence:1,change:0});
const signal=(e:number,pitch=.5)=>({low:band(e,pitch),mid:band(e,pitch),high:band(e,pitch)});
describe('musical tremor',()=>{
 it('vibrates under sustained audio rather than settling into a fixed pose',()=>{const t=new MusicTremor();t.sample(0,signal(.8));expect(t.sample(.03,signal(.8)).x).not.toBe(t.sample(.06,signal(.8)).x);});
 it('scales vibration amplitude with actual energy',()=>{const a=new MusicTremor(),b=new MusicTremor();a.sample(0,signal(.2));b.sample(0,signal(.8));expect(b.sample(.03,signal(.8)).x).toBeCloseTo(a.sample(.03,signal(.2)).x*4,10);});
 it('changes vibration frequency with tone at equal loudness',()=>{const a=new MusicTremor(),b=new MusicTremor();a.sample(0,signal(.6,.1));b.sample(0,signal(.6,.9));expect(a.sample(.05,signal(.6,.1)).rotation).not.toBe(b.sample(.05,signal(.6,.9)).rotation);});
 it('has zero net drift and bounded amplitude',()=>{const t=new MusicTremor();t.sample(0,signal(1));let sumX=0,sumY=0;for(let i=1;i<=600;i++){const m=t.sample(i/60,signal(1));sumX+=m.x;sumY+=m.y;expect(Math.abs(m.x)).toBeLessThanOrEqual(.165);expect(Math.abs(m.y)).toBeLessThanOrEqual(.155);}expect(sumX/600).toBeCloseTo(0,8);expect(sumY/600).toBeCloseTo(0,8);});
 it('is silent without energy and timing does not depend on FPS',()=>{expect(new MusicTremor().sample(1,signal(0))).toEqual({x:0,y:0,rotation:0,energy:0});const a=new MusicTremor(),b=new MusicTremor();a.sample(0,signal(.7));b.sample(0,signal(.7));for(let i=1;i<=30;i++)a.sample(i/30,signal(.7));for(let i=1;i<=60;i++)b.sample(i/60,signal(.7));expect(a.sample(1,signal(.7)).x).toBeCloseTo(b.sample(1,signal(.7)).x,10);});
});
