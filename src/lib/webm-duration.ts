interface Element { id: number; start: number; data: number; end: number; unknown: boolean }
function element(bytes: Uint8Array, start: number): Element {
  let idLength=1,mask=128;
  while(idLength<=4 && !(bytes[start]&mask)){idLength++;mask>>=1;}
  if(idLength>4)throw new Error('Cabecera WebM inválida');
  let id=0;for(let i=0;i<idLength;i++)id=id*256+bytes[start+i];
  const sizeStart=start+idLength;let sizeLength=1;mask=128;
  while(sizeLength<=8 && !(bytes[sizeStart]&mask)){sizeLength++;mask>>=1;}
  if(sizeLength>8 || sizeStart+sizeLength>bytes.length)throw new Error('Cabecera WebM incompleta');
  let size=bytes[sizeStart]&(mask-1),unknown=size===mask-1;
  for(let i=1;i<sizeLength;i++){size=size*256+bytes[sizeStart+i];unknown&&=bytes[sizeStart+i]===255;}
  const data=sizeStart+sizeLength;
  return {id,start,data,end:unknown?bytes.length:data+size,unknown};
}
function sizeVint(size:number){
  for(let n=1;n<=8;n++)if(size<2**(7*n)-1){const bytes=new Uint8Array(n);let value=size;for(let i=n-1;i>=0;i--){bytes[i]=value%256;value=Math.floor(value/256);}bytes[0]|=1<<(8-n);return bytes;}
  throw new Error('WebM demasiado grande');
}
/** Rewrite only the small Info header. Video chunks stay in the original Blob. */
export async function finalizeWebmDuration(blob:Blob,durationMs:number):Promise<Blob>{
  if(!Number.isFinite(durationMs)||durationMs<=0) return blob;
  const bytes=new Uint8Array(await blob.slice(0,1024*1024).arrayBuffer());
  let segment:Element|undefined,info:Element|undefined;
  for(let offset=0;offset<bytes.length;){const item=element(bytes,offset);if(item.id===0x18538067){segment=item;break;}offset=item.end;}
  if(!segment)throw new Error('No se encontró el segmento WebM');
  for(let offset=segment.data;offset<bytes.length;){const item=element(bytes,offset);if(item.id===0x1549a966){info=item;break;}offset=item.end;}
  if(!info || info.end>bytes.length || info.unknown)throw new Error('No se encontró la información WebM');
  let scale=1_000_000;const children:Element[]=[];
  for(let offset=info.data;offset<info.end;){const item=element(bytes,offset);if(item.end>info.end)throw new Error('Información WebM incompleta');children.push(item);if(item.id===0x2ad7b1){scale=0;for(let i=item.data;i<item.end;i++)scale=scale*256+bytes[i];}offset=item.end;}
  if(scale<=0)throw new Error('Escala temporal WebM inválida');
  const duration=new Uint8Array(11);duration.set([0x44,0x89,0x88]);new DataView(duration.buffer).setFloat64(3,durationMs*1_000_000/scale,false);
  const contents=children.filter(c=>c.id!==0x4489 && c.id!==0xbf).map(c=>bytes.slice(c.start,c.end));
  const size=contents.reduce((sum,c)=>sum+c.length,0)+duration.length;
  const header=new Blob([new Uint8Array([0x15,0x49,0xa9,0x66]),sizeVint(size),...contents,duration]);
  // MediaRecorder emits an unknown-sized streaming segment. Fixed-size files
  // are already muxed; don't shift their seek offsets through this repair path.
  if(!segment.unknown)throw new Error('Se esperaba un segmento WebM de grabación en directo');
  return new Blob([blob.slice(0,info.start),header,blob.slice(info.end)],{type:blob.type||'video/webm'});
}
