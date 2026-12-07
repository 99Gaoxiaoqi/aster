// Dumps the settings panes' real DOM geometry and flags DESIGN.md deviations.
const PORT = Number(process.argv[2] ?? 9222)
const t=await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const p=t.find(e=>e.type==='page'&&e.url.includes('index.html'))
const ws=new WebSocket(p.webSocketDebuggerUrl)
await new Promise(r=>ws.addEventListener('open',r,{once:true}))
let id=1;const pending=new Map()
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const x=pending.get(m.id);pending.delete(m.id);m.error?x.reject(Error(m.error.message)):x.resolve(m.result)}})
const send=(method,params={})=>new Promise((res,rej)=>{const i=id++;pending.set(i,{resolve:res,reject:rej});ws.send(JSON.stringify({id:i,method,params}))})
const count=(await send('Runtime.evaluate',{expression:`document.querySelectorAll('.settings-nav-item').length`,returnByValue:true})).result.value
const report=[]
for(let idx=0; idx<count; idx++){
  await send('Runtime.evaluate',{expression:`document.querySelectorAll('.settings-nav-item')[${idx}].click()`})
  await new Promise(r=>setTimeout(r,450))
  const r=await send('Runtime.evaluate',{expression:`(()=>{
const pane=document.querySelector('.settings-pane')
if(!pane) return {label:'(none)',flags:[],rows:[]}
const cs=e=>getComputedStyle(e)
const flags=[]
const bad4=v=>{const m=/^(-?[\\d.]+)px$/.exec(v);return m&&Math.round(parseFloat(m[1]))%4!==0}
const walk=(el,sel)=>{
  const s=cs(el), b=el.getBoundingClientRect()
  if(s.display==='none')return
  const ident=el.tagName.toLowerCase()+(typeof el.className==='string'&&el.className?'.'+el.className.trim().split(/\\s+/).join('.'):'')
  if(el.classList.contains('settings-card')){const parent=el.parentElement;if(parent&&parent.classList.contains('settings-card'))flags.push('nested card: '+sel+' ('+ident+')')}
  if(el.tagName==='BUTTON'&&b.width>0){if(!el.className)flags.push('unclassed button: "'+el.textContent.trim().slice(0,24)+'" '+sel);if(s.borderRadius==='0px'&&s.borderTopWidth!=='0px')flags.push('square bordered button: "'+el.textContent.trim().slice(0,24)+'" '+sel)}
  if(el.tagName==='P'&&el.classList.contains('hint'))flags.push('hint subtitle: "'+el.textContent.trim().slice(0,80)+'"')
  if(!/^(400|600|700)$/.test(s.fontWeight))flags.push('weight '+s.fontWeight+': '+ident+' "'+el.textContent.trim().slice(0,30)+'"')
  for(const prop of ['paddingTop','paddingBottom','paddingLeft','paddingRight','marginTop','marginBottom','rowGap','columnGap','height'])if(bad4(s[prop])&&s[prop]!=='auto')flags.push('off-grid '+prop+'='+s[prop]+': '+ident)
  if(s.boxShadow!=='none')flags.push('shadow: '+ident+' '+s.boxShadow)
  for(const c of el.children)walk(c,sel+'>'+ident)
}
walk(pane,'')
const rows=[]
const collect=(el)=>{
  const b=el.getBoundingClientRect();const s=cs(el)
  if(['H3','LABEL','P','BUTTON','SELECT','INPUT','TEXTAREA','LI','H4','STRONG','SPAN'].includes(el.tagName)&&el.children.length===0&&b.width>0){
    rows.push({tag:el.tagName.toLowerCase(),cls:typeof el.className==='string'?el.className:'',text:el.textContent.trim().slice(0,90),x:Math.round(b.x),y:Math.round(b.y),w:Math.round(b.width),h:Math.round(b.height),fw:s.fontWeight,fs:s.fontSize,color:s.color,bg:s.backgroundColor,bd:s.borderTopWidth+' '+s.borderTopColor,r:s.borderTopLeftRadius})
  }
  for(const c of el.children)collect(c)
}
collect(pane)
return {flags:[...new Set(flags)],rows}
})()`,returnByValue:true})
  report.push({index:idx,label:(await send('Runtime.evaluate',{expression:`document.querySelector('.settings-nav-item[aria-current="page"]')?.textContent.trim()`,returnByValue:true})).result.value,...r.result.value})
}
console.log(JSON.stringify(report,null,1))
ws.close()
