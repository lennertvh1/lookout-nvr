import fs from 'node:fs';import {DatabaseSync} from 'node:sqlite'; import {MotionDetector} from './motion.js'; import {Watch} from './moving.js';
const d=new DatabaseSync('/tmp/l.db'),cf=JSON.parse(d.prepare('select config from cameras').get().config);const mo=new MotionDetector({width:2688,height:1512,sensitivity:cf.sensitivity,zones:cf.zones}),w=new Watch(mo);mo.process=(l)=>mo.compare(l);
const hm=(t)=>new Date(t).toISOString().slice(11,19);let ev=null,det=[],n=0,t0,t1;const out=[];
const open=(t,s)=>ev||=({s:Math.max(s,t-6000),last:t,l:{}}),add=(k,b,s)=>{const x=ev.l[k]||={n:0,b,s};x.n++;if(s>x.s){x.s=s;x.b=b}},close=()=>{out.push(ev);ev=null};
for(const f of fs.readdirSync('/out').filter(x=>x.endsWith('.jsonl')).sort())for(const line of fs.readFileSync('/out/'+f,'utf8').split('\n')){if(!line)continue;const r=JSON.parse(line),b=Buffer.from(r.l,'base64'),l=Float32Array.from(new Uint16Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)),x=>x/200),t=r.t;t0??=t;t1=t;n++;if(r.d)det=r.d;
if(ev&&t-ev.last>6000)close();const m=w.frame(l,t,{busy:!!ev,sees:true});if(m.moving){open(t,m.moving.start);ev.last=m.moving.times.at(-1);add('motion',m.moving.box,m.moving.score)}
if(m.look)for(const o of w.found(det,m.maybe,t)){const h=w.take();open(t,h?h.start:t);ev.last=t;add(o.label,o.box,o.score)}}
if(ev)close();const old=d.prepare("select type,count(*) n from events where start>=? and start<? group by type").all(t0,t1).map(x=>x.type+':'+x.n).join(' ');
const ty=(e)=>['person','vehicle','animal','motion'].find(k=>e.l[k]),cnt={};out.forEach(e=>cnt[ty(e)]=(cnt[ty(e)]||0)+1);
console.log(hm(t0),hm(t1),'minutes',(n/300).toFixed(1),'OLD',old,'NEW',JSON.stringify(cnt),'parked',JSON.stringify(w.objects.parked.map(p=>p.box.map(x=>+x.toFixed(2)))));
out.forEach(e=>console.log(hm(e.s),Math.round((e.last-e.s)/1000)+'s',Object.entries(e.l).map(([k,v])=>`${k}x${v.n} [${v.b.map(x=>x.toFixed(2))}] ${v.s.toFixed(2)}`).join(' | ')));
