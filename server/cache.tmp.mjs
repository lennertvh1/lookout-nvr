import {DatabaseSync} from 'node:sqlite'; import {spawn} from 'node:child_process'; import fs from 'node:fs';
import {MotionDetector,FRAME_BYTES} from './motion.js'; import {detect,initDetector,detector} from '/app/server/detect.js';
await initDetector(); const d=new DatabaseSync('/tmp/l.db'); const [i0,k]=process.argv.slice(2).map(Number),END=Number(process.argv[4]);
const all=d.prepare('select * from segments where start<? order by start').all(END),q=Math.ceil(all.length/k),segs=all.slice(i0*q,(i0+1)*q),mo=new MotionDetector({width:2688,height:1512});
const out=fs.openSync(`/out/c${i0}.part`,'w');let n=0,m=0;
for(const s of segs){const p=spawn('ffmpeg',['-v','quiet','-threads','2','-i','file:/recordings/'+s.path,'-an','-vf','fps=5,scale=416:416:force_original_aspect_ratio=decrease,pad=416:416:0:0:color=0x727272','-pix_fmt','bgr24','-f','rawvideo','-'],{stdio:['ignore','pipe','ignore']});
let parts=[],len=0,i=0;for await(const c of p.stdout){parts.push(c);len+=c.length;if(len<FRAME_BYTES)continue;let b=Buffer.concat(parts);while(b.length>=FRAME_BYTES){const f=b.subarray(0,FRAME_BYTES);b=b.subarray(FRAME_BYTES);
const l=mo.luma(f),u=Uint16Array.from(l,x=>Math.round(x*200)),r={t:s.start+i++*200,l:Buffer.from(u.buffer).toString('base64')};if(n++%2===0)r.d=(await detect(f,mo.contentW,mo.contentH,.3)).map(o=>({label:o.label,score:+o.score.toFixed(3),box:o.box.map(x=>+x.toFixed(4))}));fs.writeSync(out,JSON.stringify(r)+'\n')}parts=[b];len=b.length}
if(++m%6===0)console.log(m+'/'+segs.length,Math.round(detector.avgMs)+'ms')}
fs.renameSync(`/out/c${i0}.part`,`/out/c${i0}.jsonl`);console.log('done',n)
