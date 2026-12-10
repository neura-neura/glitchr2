import { describe,it,expect } from 'vitest';
import { finalizeWebmDuration } from './webm-duration';
const source=new Uint8Array([0x1a,0x45,0xdf,0xa3,0x80,0x18,0x53,0x80,0x67,0xff,0x15,0x49,0xa9,0x66,0x87,0x2a,0xd7,0xb1,0x83,0x0f,0x42,0x40,0x1f,0x43,0xb6,0x75,0x83,0xe7,0x81,0x00]);
describe('finalized WebM duration',()=>{
  it('writes duration while preserving all media data and timestamp scale',async()=>{
    const result=new Uint8Array(await (await finalizeWebmDuration(new Blob([source]),58000)).arrayBuffer());
    const duration=result.findIndex((_,i)=>result[i]===0x44&&result[i+1]===0x89);
    expect(new DataView(result.buffer).getFloat64(duration+3,false)).toBe(58000);
    expect(result.slice(-8)).toEqual(source.slice(-8));
    expect(result.slice(0,10)).toEqual(source.slice(0,10));
  });
  it('replaces existing duration without duplicating it',async()=>{
    const first=await finalizeWebmDuration(new Blob([source]),1000);
    const second=await finalizeWebmDuration(first,58000);
    expect(second.size).toBe(first.size);
    const bytes=new Uint8Array(await second.arrayBuffer());
    const duration=bytes.findIndex((_,i)=>bytes[i]===0x44&&bytes[i+1]===0x89);
    expect(new DataView(bytes.buffer).getFloat64(duration+3,false)).toBe(58000);
  });
  it('rejects damaged recordings and leaves unknown duration untouched',async()=>{
    const blob=new Blob([new Uint8Array([0,0,0])]);
    expect(await finalizeWebmDuration(blob,0)).toBe(blob);
    await expect(finalizeWebmDuration(blob,1000)).rejects.toThrow();
  });
});
