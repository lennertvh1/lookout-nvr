// plays recordings through old (counts from db) and new logic
import {DatabaseSync} from 'node:sqlite'; import {spawn} from 'node:child_process';
import {MotionDetector,FRAME_BYTES} from '/new/motion.js'; import {Watch} from '/new/moving.js';
import {detect,initDetector,detector} from '/app/server/detect.js'; import {RECORDINGS} from '/app/server/config.js';
await initDetector(); const d=new DatabaseSync('/tmp/l.db'); const cf=JSON.parse(d.prepare('select config from cameras').get().config);
const [from,to]=process.argv.slice(2).map(Number); const segs=d.prepare('select * from segments where start>=? and start<? order by start').all(from,to);
const mo=new MotionDetector({width:2688,height:1512,sensitivity:cf.sensitivity,zones:cf.zones}),w=new Watch(mo);let ev=null,looks=0,n=0;const out=[];
const hm=(t)=>new Date(t).toISOString().slice(11,19);
const open=(t,s)=>ev||(ev={s,last:t,l:{}});const close=()=>{out.push(hm(ev.s)+' '+Math.round((ev.last-ev.s)/1000)+'s '+Object.entries(ev.l).map(([k,v])=>k+'x'+v.n+' '+v.b.map(x=>x.toFixed(2)).join(',')+(v.s?' '+v.s.toFixed(2):'')).join(' | '));ev=null};
const add=(e,k,b,s)=>{const x=e.l[k]||={n:0,b,s};x.n++;if(s>x.s){x.s=s;x.b=b}};
for(const s of segs){const p=spawn('ffmpeg',['-v','quiet','-threads','2','-i','file:'+RECORDINGS+'/'+s.path,'-an','-vf','fps=5,scale=416:416:force_original_aspect_ratio=decrease,pad=416:416:0:0:color=0x727272','-pix_fmt','bgr24','-f','rawvideo','-'],{stdio:['ignore','pipe','ignore']});
let buf=Buffer.alloc(0),i=0;for await(const c of p.stdout){buf=Buffer.concat([buf,c]);while(buf.length>=FRAME_BYTES){const f=buf.subarray(0,FRAME_BYTES);buf=buf.subarray(FRAME_BYTES);const t=s.start+i++*200;n++;
if(ev&&t-ev.last>6000)close();const r=w.frame(f,t);if(r.moving){const e=open(t,r.moving.start);e.last=t;add(e,'motion',r.moving.box)}
if(r.look){looks++;for(const o of w.found(await detect(f,mo.contentW,mo.contentH,.3)||[],r.maybe,t)){const e=open(t,t);e.last=t;add(e,o.label,o.box,o.score)}}}}}
if(ev)close();const old=d.prepare("select type,count(*) n from events where start>=? and start<? group by type").all(from,to).map(x=>x.type+':'+x.n).join(' ');
console.log(`${hm(from)} min ${(n/300).toFixed(1)} looks ${looks} avg ${Math.round(detector.avgMs)}ms OLD ${old} NEW ${out.length} parked ${JSON.stringify(w.objects.parked.map(p=>p.box.map(x=>+x.toFixed(2))))}`);out.forEach(x=>console.log('  '+x));
