import {readGuestPDF,mergeReports} from './pdf-import.js';
import {today} from './domain.js';
import {buildReviewBatch,sameRateEvidence,validatedSuggestions} from './package-review.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function mountPdfWorkflow({getStore,notify,onImported}){
 const $=s=>document.querySelector(s);let generation=0,reports=[],rooms={},version=null,rateRules={mapping:{},version:null},draftDate='',originals={},processing=false,reviewRequest=null;
 const aiEndpoint=location.hostname==='127.0.0.1'
  ? './api/package-review'
  : 'https://breakfast-ai.layaresorthotel.workers.dev/api/package-review';
 function aiRequest(options){
  return fetch(aiEndpoint,{...options,redirect:'error'});
 }
 const testButton=$('#openai-test'), testStatus=$('#openai-test-status');
 testButton.addEventListener('click',async()=>{
  testButton.disabled=true;testStatus.textContent='กำลังส่งตัวอย่างสมมติให้ OpenAI…';
  try{
   const response=await aiRequest({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({entries:[{id:0,locked:false,signals:[{source:'Reservation',text:'breakfast included'}]}]})});
   if(!response.headers.get('content-type')?.includes('application/json'))throw new Error('ตรวจ URL และการตั้งค่า Worker');
   const data=await response.json();
   if(!response.ok)throw new Error(data.error||'ทดสอบไม่สำเร็จ');
   testStatus.textContent=data.results?.[0]?.pkg==='RB'?'เชื่อมต่อสำเร็จ · OpenAI ตอบ RB สำหรับตัวอย่างรวมอาหารเช้า':'OpenAI ตอบกลับแล้ว แต่ผลตัวอย่างยังไม่ตรงที่คาด';
  }catch(error){testStatus.textContent='ทดสอบไม่สำเร็จ · '+error.message;}
  finally{testButton.disabled=false;}
 });
 $('#pdf-date').value=today();
 function reset(){reviewRequest?.abort();$('#pdf-results').inert=false;generation++;reports=[];rooms={};$('#pdf-results').textContent='';$('#pdf-progress').textContent='';}
 function fail(e){notify(e.message||'นำเข้าไม่สำเร็จ',true);}
 function network(){if(!getStore()?.demo&&!getStore()?.local&&!navigator.onLine)throw new Error('กรุณาเชื่อมต่ออินเทอร์เน็ต');if(getStore()?.user.role!=='admin')throw new Error('เฉพาะผู้ดูแลเท่านั้น');}
 for(const id of ['pdf-date','pdf-files'])$('#'+id).addEventListener('change',reset);
 document.addEventListener('laya-session-change',reset);
 $('#read-pdfs').addEventListener('click',async()=>{
  if(processing)return;reset();const gen=generation;const store=getStore();const files=[...$('#pdf-files').files];draftDate=$('#pdf-date').value;
  try{network();if(!draftDate||!files.length)throw new Error('เลือกวันที่และไฟล์ PDF ก่อน');if(files.length>5)throw new Error('เลือกได้ไม่เกิน 5 ไฟล์ต่อครั้ง');processing=true;$('#read-pdfs').disabled=true;
   const hashes=new Set(),parsed=[];
   for(const file of files){const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()))).join(',');if(hashes.has(hash))throw new Error('เลือกไฟล์เนื้อหาเดียวกันซ้ำ กรุณาเลือกใหม่');hashes.add(hash);const report=await readGuestPDF(file,(n,total)=>{if(gen===generation)$('#pdf-progress').textContent=`กำลังอ่าน ${file.name} · หน้า ${n}/${total}`;});if(report.errors.length)throw new Error(file.name+'\n'+report.errors.join('\n'));parsed.push(report);}
   const [old,rules]=await Promise.all([store.getDay(draftDate),store.getRateRules()]);if(gen!==generation||getStore()!==store)return;
   version=old?.version||null;rateRules=rules;reports=parsed;rooms=mergeReports(reports,draftDate,rateRules.mapping);originals=structuredClone(rooms);render();$('#pdf-progress').textContent='อ่านครบและตรวจยอดรวมท้ายรายงานแล้ว';
  }catch(e){if(gen===generation){$('#pdf-progress').textContent='ยังไม่ได้บันทึกข้อมูล';fail(e);}}finally{processing=false;$('#read-pdfs').disabled=false;}
 });
 function mountOpenAIReview(comparisons,mismatch){
  const panel=$('#pdf-results');
  panel.inert=false;
  const ack=$('#pdf-date-ack');
  let mode='busy',saving=false;
  const sync=()=>{
   save.disabled=saving||mode==='busy'||(mode==='manual'&&!manual.checked)||(mismatch&&!ack.checked);
  };
  const button=$('#review-packages'), status=$('#review-package-status');
  const save=$('#save-pdf-roster');save.disabled=true;
  status.insertAdjacentHTML('afterend','<div id="manual-review" hidden><label class="paid-check"><input type="checkbox" id="manual-ack"><span>ฉันตรวจสิทธิ์ RO/RB และจำนวนผู้พักแล้ว ห้องที่ไม่แน่ใจตั้งเป็นรอตรวจสอบไว้แล้ว</span></label></div>');
  const manual=$('#manual-ack'),box=$('#manual-review');
  manual.addEventListener('change',sync);
  ack?.addEventListener('change',sync);
  panel.querySelectorAll('[data-field]').forEach(field=>field.addEventListener('input',()=>{manual.checked=false;sync();}));
  button.addEventListener('click',async()=>{
   if(saving)return;
   mode='busy';manual.checked=false;box.hidden=true;
   const request=new AbortController(), gen=generation;
   reviewRequest=request;save.disabled=true;
   button.disabled=true;
   const panel=$('#pdf-results');panel.inert=true;
   const suggestions=new Map();
   const rows=new Map([...$('#pdf-results').querySelectorAll('[data-review-room]')].map(row=>[row.dataset.reviewRoom,row]));
   for(const row of rows.values())row.querySelector('[data-ai-suggestion]').textContent='กำลังตรวจด้วย AI';
   let timer;
   try{
    const {roomKeys,entries}=buildReviewBatch(rooms,comparisons);
    if(!entries.length)throw new Error('ไม่มีข้อมูลสำหรับส่งตรวจ');
    for(let offset=0;offset<entries.length;offset+=16){
     const batch=entries.slice(offset,offset+16);
     status.textContent='กำลังตรวจ '+(offset+1)+'–'+(offset+batch.length)+' / '+entries.length+' ห้อง';
     timer=setTimeout(()=>request.abort("timeout"),45000);
     const response=await aiRequest({
      method:'POST',headers:{'Content-Type':'application/json'},signal:request.signal,body:JSON.stringify({entries:batch})
     });
     if(!response.headers.get('content-type')?.includes('application/json'))throw new Error('ตรวจ URL และการตั้งค่า Worker');
     const data=await response.json();
     clearTimeout(timer);
     if(!response.ok)throw new Error('HTTP '+response.status+' · '+(data.error||'ตรวจด้วย OpenAI ไม่สำเร็จ'));
     for(const [id,result] of validatedSuggestions(batch,data.results))suggestions.set(id,result);
    }
    if(gen!==generation||!button.isConnected||request.signal.aborted)return;
    const counts={RO:0,RB:0,REVIEW:0};
    for(const entry of entries){
     const key=roomKeys[entry.id],row=rows.get(key),room=rooms[key],result=suggestions.get(entry.id);
     const conflict=result && originals[key].pkg!=='REVIEW' && result.pkg!==originals[key].pkg;
     const pkg=result&&!conflict?result.pkg:'REVIEW';
     counts[pkg]++;
     const signal=result&&entry.signals[result.evidence];
     const reason=signal?signal.source+' · '+signal.text:'';
     const summary=conflict?'AI และผลอ่านในเครื่องขัดกัน · '+reason:
       pkg==='REVIEW'?(entry.locked?'ข้อมูลขัดกันหรือไม่ครบ · '+room.issues.join(' / '):'ไม่มีข้อมูลเพียงพอให้ AI ยืนยันสิทธิ์ · กรุณาตรวจ FO'):
       'AI สรุป '+pkg+' · '+reason;
     room.aiReview={pkg,summary};
     row.querySelector('[data-ai-suggestion]').textContent=summary;
     row.querySelector('[data-field=pkg]').value=pkg;
     room.pkg=pkg;
     row.dataset.originalReview=String(pkg==='REVIEW');
    }
    $('#pdf-only-review').dispatchEvent(new Event('change'));
    $('#pdf-results [data-field=pkg]')?.dispatchEvent(new Event('input'));
    mode='ai';sync();
    status.textContent='AI ตรวจครบ '+entries.length+' ห้อง · RO '+counts.RO+' · RB '+counts.RB+' · ต้องตรวจ '+counts.REVIEW;
   }catch(error){
    if(gen===generation&&button.isConnected&&(!request.signal.aborted||request.signal.reason==='timeout')){
     mode='manual';box.hidden=false;
     status.textContent='AI ตรวจไม่สำเร็จ · '+(request.signal.aborted?'หมดเวลารอ 45 วินาที':error.message)+' · ลองใหม่หรือเลื่อนตรวจทุกห้องแล้วติ๊กยืนยันด้วยตนเอง';
     for(const row of rows.values())row.querySelector('[data-ai-suggestion]').textContent='AI รอบนี้ไม่สำเร็จ · กรุณาตรวจสิทธิ์เอง';
     $('#pdf-only-review').checked=false;
     for(const row of rows.values())row.hidden=false;
     sync();
    }
   }finally{
    clearTimeout(timer);
    if(reviewRequest===request)reviewRequest=null;
    if(button.isConnected){button.disabled=false;panel.inert=false;}
   }
  });
  button.click();
  return active=>{saving=active;button.disabled=active;sync();};
 }
 function render(){
  reviewRequest?.abort();
  const values=Object.values(rooms),pending=values.filter(r=>r.pkg==='REVIEW').length,dates=[...new Set(reports.flatMap(r=>r.dates))];const mismatch=!dates.length||dates.some(d=>d!==draftDate);
  const codes=[...new Set(values.flatMap(r=>r.rates).filter(Boolean))].sort();
  const comparisons=sameRateEvidence(rooms,reports);
  $('#pdf-results').innerHTML='<div class="preview-count">'+values.length+' ห้องพัก · '+values.reduce((s,r)=>s+r.pax,0)+' คนสำหรับรับลูกค้า · รอตรวจ '+pending+' ห้อง</div><p class="hint">ยอด Adl.+Chl. ของห้องพักที่นำเข้า '+values.reduce((n,r)=>n+r.reportedPax,0)+' คน · ใช้จำนวนแถวรายชื่อที่มากกว่าใน '+values.filter(r=>r.guestRows>r.reportedPax).length+' ห้อง (ดูรายละเอียดโดยยกเลิกตัวกรองรอตรวจสอบ)</p>'+reports.map(r=>'<div class="pdf-source"><strong>'+esc(r.source)+'</strong><br><small>'+r.pages+' หน้า · หัวรายงาน '+r.dates.map(esc).join(', ')+' · รวม '+r.totals.rooms+' ห้องในเอกสาร · ตัดห้องนอกตึก A–D / PM / POS '+r.excluded.length+' ห้อง</small></div>').join('')+(mismatch?'<label class="paid-check"><input type="checkbox" id="pdf-date-ack"><span>หัวรายงาน '+dates.map(esc).join(', ')+' ไม่ตรงกับวันบริการ '+esc(draftDate)+' — ฉันตรวจสอบแล้วว่าใช้รายงานชุดนี้กับวันที่เลือกได้</span></label>':'')+(version?'<div class="notice">มีข้อมูลของวันนี้อยู่แล้ว การยืนยันจะแทนที่รายชื่อด้วย PDF ชุดนี้ทั้งหมด โดยคงประวัติการเข้าทานไว้ โปรดเลือกไฟล์ให้ครบทั้งสองส่วน</div>':'')+
   '<details><summary>กำหนดความหมาย Rate Code สำหรับใช้ครั้งต่อไป</summary><p class="hint">เลือก RO หรือ RB ต่อ Rate Code แล้วบันทึกครั้งเดียว ระบบจะใช้กับทุกห้องที่มีรหัสเดียวกันในครั้งต่อไป</p><div class="table-wrap"><table><thead><tr><th>Rate Code</th><th>หลักฐานจากหมายเหตุในไฟล์</th><th>ความหมายที่ยืนยัน</th></tr></thead><tbody>'+codes.map((code,i)=>{const evidence=[...new Set(reports.flatMap(r=>r.records).filter(r=>r.rate===code).flatMap(r=>r.evidence.filter(e=>e.kind!=='Rate Code').map(e=>e.pkg)))];return '<tr><td>'+esc(code)+'</td><td>'+esc(evidence.join(' / ')||'ไม่มี')+'</td><td><select data-rate-index="'+i+'"><option value="">ยังไม่กำหนด</option><option value="RO" '+(rateRules.mapping[code]==='RO'?'selected':'')+'>RO</option><option value="RB" '+(rateRules.mapping[code]==='RB'?'selected':'')+'>RB</option></select></td></tr>';}).join('')+'</tbody></table></div><button id="save-rate-rules">บันทึกรหัสและอ่านผลใหม่</button><p class="hint">การอ่านผลใหม่จะล้างการแก้ไขรายห้องที่ยังไม่ยืนยันด้านล่าง</p></details>'+
   '<div class="report-actions pdf-ai-actions"><button id="review-packages" type="button">ตรวจทุกห้องด้วย OpenAI อีกครั้ง</button><span id="review-package-status" class="hint" role="status"></span></div>'+
   '<div class="notice">รวมทุกแถวของห้องเดียวกัน: ใช้ยอดที่มากกว่าระหว่างผลรวม Adl.+Chl. กับจำนวนแถวรายชื่อ ไม่บวกผู้ร่วมพักซ้ำกับยอดรวมของแถวหลัก แถวข้อมูลเหมือนกันทุกช่องจะไม่นับซ้ำและแจ้งให้ตรวจ</div><div class="pdf-filter"><label><input id="pdf-only-review" type="checkbox" checked> แสดงเฉพาะห้องที่รอตรวจสอบ</label><span id="pdf-count-summary"></span></div><div class="table-wrap"><table class="pdf-review"><thead><tr><th>ห้อง / ผู้พัก</th><th>หลักฐานสิทธิ์</th><th>สถานะ</th><th>คนรวม</th></tr></thead><tbody>'+values.map(r=>'<tr data-review-room="'+r.room+'" data-original-review="'+(r.pkg==='REVIEW')+'"><td><strong>'+r.room+'</strong><br>'+r.names.map(esc).join('<br>')+'<small class="pdf-detail">'+r.guestRows+' แถวรายชื่อ · Adl. '+r.adults+' + Chl. '+r.children+'<br>'+r.countNotes.map(esc).join('<br>')+'<br>'+r.sources.map(esc).join('<br>')+'</small></td><td>'+r.evidence.map(e=>esc(e.kind+': '+(e.code?e.code+' → ':'')+e.pkg)).join('<br>')+'<small class="pdf-detail">Rate: '+r.rates.map(esc).join(', ')+'</small>'+(r.issues.length?'<div class="error">'+r.issues.map(esc).join('<br>')+'</div>':'')+(r.lines?.length?'<details class="room-source-lines"><summary>ดูข้อความทุกบรรทัดที่อ่านได้</summary><div class="pre">'+esc(r.lines.map(l=>'หน้า '+l.page+' · '+l.text).join('\n'))+'</div></details>':'')+(comparisons.get(r.room)||[]).map(({rate,counts})=>'<small class="pdf-detail">รหัส '+esc(rate)+' ในห้องอื่นของไฟล์เดียวกัน · RO '+counts.RO+' / RB '+counts.RB+' ห้อง · ให้ FO ยืนยัน</small>').join('')+'<div data-ai-suggestion class="pdf-detail"></div></td><td><select data-field="pkg" aria-label="สถานะห้อง '+r.room+'">'+['REVIEW','RO','RB'].map(v=>'<option value="'+v+'" '+(r.pkg===v?'selected':'')+'>'+(v==='REVIEW'?(r.detectedPkg?r.detectedPkg+' · รอตรวจข้อมูล':'รอตรวจสอบ'):v)+'</option>').join('')+'</select></td><td><input data-field="pax" aria-label="จำนวนผู้พักห้อง '+r.room+'" type="number" min="0" max="50" step="1" value="'+r.pax+'"></td></tr>').join('')+'</tbody></table></div><div class="notice">ห้องที่ยังรอตรวจสอบจะนำเข้าเป็นสถานะรอตรวจ และไม่สามารถบันทึกเข้าทานได้จนกว่าจะยืนยันสิทธิ์</div><button id="save-pdf-roster" class="primary full">ยืนยันนำเข้ารายงาน PDF</button>';
  for(const row of $('#pdf-results').querySelectorAll('[data-review-room]'))row.querySelector('[data-ai-suggestion]').textContent='AI ยังไม่ตรวจห้องนี้';

  const filter=()=>{document.querySelectorAll('[data-review-room]').forEach(row=>row.hidden=$('#pdf-only-review').checked&&row.dataset.originalReview!=='true');};$('#pdf-only-review').addEventListener('change',filter);filter();
  function update(){let count=0;for(const row of document.querySelectorAll('[data-review-room]')){const r=rooms[row.dataset.reviewRoom];r.pkg=row.querySelector('[data-field=pkg]').value;r.pax=Number(row.querySelector('[data-field=pax]').value);if(r.pkg==='REVIEW')count++;}$('#pdf-count-summary').textContent='คงเหลือรอตรวจ '+count+' ห้อง';}$('#pdf-results').querySelectorAll('[data-field]').forEach(x=>x.addEventListener('input',update));update();
  $('#save-rate-rules').addEventListener('click',async()=>{const b=$('#save-rate-rules');b.disabled=true;try{network();const map={...rateRules.mapping};$('#pdf-results').querySelectorAll('[data-rate-index]').forEach(s=>{const code=codes[Number(s.dataset.rateIndex)];if(s.value)map[code]=s.value;else delete map[code];});if(!confirm('บันทึกความหมาย Rate Code และอ่านผลรายห้องใหม่?'))return;const store=getStore(),gen=generation;await store.saveRateRules(map,rateRules.version);const rules=await store.getRateRules();if(gen!==generation||store!==getStore())return;rateRules=rules;rooms=mergeReports(reports,draftDate,rateRules.mapping);originals=structuredClone(rooms);render();notify('บันทึกกฎ Rate Code แล้ว');}catch(e){fail(e);}finally{if(b.isConnected)b.disabled=false;}});
  const setSaving=mountOpenAIReview(comparisons,mismatch);
  $('#save-pdf-roster').addEventListener('click',async()=>{const b=$('#save-pdf-roster');if(b.disabled)return;setSaving(true);try{network();update();if(mismatch&&!$('#pdf-date-ack').checked)throw new Error('กรุณาตรวจและยืนยันวันที่หัวรายงานก่อน');const store=getStore(),payload=structuredClone(rooms),date=draftDate,expected=version,gen=generation;
   for(const r of Object.values(payload)){if(!Number.isInteger(r.pax)||r.pax<0||r.pax>50)throw new Error('ห้อง '+r.room+': จำนวนผู้พักต้องเป็น 0–50');if(r.pkg!=='REVIEW'&&r.pax===0)throw new Error('ห้อง '+r.room+': ต้องมีจำนวนผู้พัก หรือคงสถานะรอตรวจ');const old=originals[r.room];if(r.pkg!==(r.aiReview?.pkg??old.pkg)||r.pax!==old.pax)r.reviewedBy=store.user.uid;delete r.packageComments;}
   if(Object.keys(payload).length>1500||new TextEncoder().encode(JSON.stringify(payload)).length>700000)throw new Error('ข้อมูลใหญ่เกินขนาด 700 KB / 1,500 ห้อง');
   const held=Object.values(payload).filter(r=>r.pkg==='REVIEW').length;if(!confirm(`ยืนยัน ${Object.keys(payload).length} ห้อง สำหรับวันที่ ${date} (รอตรวจ ${held} ห้อง)?`))return;
   await store.importDay(date,payload,expected);if(gen===generation){reset();onImported();}notify('นำเข้า PDF สำเร็จ · ห้องรอตรวจ '+held+' ห้อง');
  }catch(e){fail(e);}finally{if(b.isConnected)setSaving(false);}});
 }
}

