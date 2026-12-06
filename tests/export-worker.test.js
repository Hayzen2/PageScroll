import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { raster } from '../src/workers/raster.js';
import { encodeImage } from '../src/workers/image-encoding.js';
import { documentPlan } from '../src/shared/pagination.js';

// Minimal Canvas API double. Enforces the same first-context option rule as
// Chromium, with deterministic RGBA rows and fake compressed JPEG payloads.
// Real browser codecs and rendering are intentionally outside this unit test.
const firstContexts = [];
class TestCanvas {
  constructor(width,height){ this.width=width; this.height=height; }
  getContext(_type, options){
    if (!this.ctx) {
      const attributes = {...options};
      firstContexts.push(attributes);
      this.ctx = {
        fillRect(){}, drawImage(){}, getContextAttributes:()=>attributes,
        getImageData(_x,y,w,h){
          assert.equal(attributes.willReadFrequently,true,'readback must be opted in on the first context request');
          const data=new Uint8ClampedArray(w*h*4);
          for(let i=0;i<data.length;i+=4){data[i]=11;data[i+1]=(y+Math.floor(i/4/w))%256;data[i+2]=79;data[i+3]=255;}
          return {data};
        },
      };
    }
    return this.ctx;
  }
  async convertToBlob({type,quality}) {return new Blob([new Uint8Array(type==='image/png'?121:Math.round(1000*(quality||1)))],{type});}
}
globalThis.OffscreenCanvas=TestCanvas;
globalThis.createImageBitmap=async()=>({close(){}});
const tiles=[{start:0,end:280,sx:0,sy:0,sw:100,sh:280,blob:new Blob()}];

test('lossless repeated readback uses first-context hint and preserves RGB bytes',async()=>{
  const canvas=await raster(tiles,100,0,0,100,140,1,{readback:true});
  const {rgb}=await encodeImage(canvas,'lossless');
  const raw=inflateSync(rgb);
  assert.equal(raw.length,100*140*3);
  assert.deepEqual([...raw.subarray(100*64*3,100*64*3+3)],[11,64,79]);
  assert.deepEqual([...raw.subarray(-3)],[11,139,79]);
  assert.equal(canvas.getContext('2d').getContextAttributes().willReadFrequently,true);
});

test('JPEG raster does not request software readback and canvas guard rejects oversized pages',async()=>{
  const canvas=await raster(tiles,100,0,0,100,100);
  assert.equal(canvas.getContext('2d').getContextAttributes().willReadFrequently,false);
  await assert.rejects(raster([],100,0,0,40000,1),/too large/);
});

test('worker returns exact PDF lengths for every quality and a PNG blob',async()=>{
  const messages=[];
  globalThis.self={postMessage:m=>messages.push(m)};
  await import('../src/workers/export.js');
  const plan=documentPlan([{x:0,y:0,w:100,h:140},{x:0,y:140,w:100,h:140}],{x:0,y:0,w:100,h:280});
  const send=async(type,extra={})=>{messages.length=0;await self.onmessage({data:{type,tiles,W:100,plan,...extra}});assert.equal(messages.filter(m=>m.type==='error').length,0,JSON.stringify(messages));return [...messages];};
  const sizes=await send('sizes',{preferred:'lossless'});
  assert.equal(sizes.filter(m=>m.type==='progress').length,8);
  assert.equal(sizes.filter(m=>m.type==='size').length,4);
  for(const item of sizes.filter(m=>m.type==='size')){
    const file=(await send('pdf',{quality:item.quality})).find(m=>m.type==='file');
    assert.equal(file.blob.size,item.bytes);
    assert.match(await file.blob.text(),/\/Type \/Pages \/Count 2/);
  }
  const png=(await send('png',{area:{x:0,y:0,w:100,h:100}})).find(m=>m.type==='file');
  assert.equal(png.blob.type,'image/png');
});
