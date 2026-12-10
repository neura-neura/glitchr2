import { describe, it, expect } from 'vitest';
import { AudioMotionEnvelope } from './audio-motion';
describe('musical motion intensity', () => {
  it('moves more for louder hits regardless of detector flags', () => {
    const weak = new AudioMotionEnvelope(), strong = new AudioMotionEnvelope();
    weak.sample(0, 0); strong.sample(0, 0);
    expect(strong.sample(.05, .8)).toBeGreaterThan(weak.sample(.05, .2) * 3);
  });
  it('releases with equal timing at 30 and 60 fps and stays silent at zero', () => {
    const slow = new AudioMotionEnvelope(), fast = new AudioMotionEnvelope();
    slow.sample(0, .8); fast.sample(0, .8);
    for(let f=1;f<=30;f++)slow.sample(f/30,0);
    let result=0; for(let f=1;f<=60;f++)result=fast.sample(f/60,0);
    expect(result).toBeCloseTo(slow.sample(1,0),10);
    expect(new AudioMotionEnvelope().sample(1,0)).toBe(0);
  });
  it('tracks amplitude changes while a peak is held and rejects invalid input', () => {
    const envelope = new AudioMotionEnvelope();
    envelope.sample(0,.1,.2);
    const before=envelope.sample(.1,.1,.2);
    expect(envelope.sample(.2,.1,.9)).toBeGreaterThan(before);
    expect(envelope.sample(.3,NaN,Infinity)).toBeLessThan(.9);
  });
});
