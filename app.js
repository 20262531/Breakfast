import {createAutoBackup} from './auto-backup.js';
import {splitPhaseReports,phaseSheetRows,eventRoom,eventBuilding} from './phase-reports.js';
import {mountPdfWorkflow} from './pdf-workflow.js';
import {localStore,readBackup} from './local-store.js';
import {today,roomNumber,buildings,parseCSV,buildRoster,csvString} from './domain.js';
import {demoStore} from './store.js';
const $=s=>document.querySelector(s);const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>(Number(n||0)/100).toLocaleString('th-TH',{style:'currency',currency:'THB'});
const time=t=>{if(!t)return 'กำลังยืนยัน';const d=t.toDate?t.toDate():new Date(t);return d.toLocaleTimeString('th-TH',{timeZone:'Asia/Bangkok',hour:'2-digit',minute:'2-digit',second:'2-digit'});};
const roomBalance=(pax,count)=>count>pax?'เกิน '+(count-pax)+' คน':'เหลือ '+(pax-count)+' คน';
const sortEvents=events=>[...events].sort((a,b)=>{const n=x=>x?.toMillis?x.toMillis():new Date(x||0).getTime();return n(b.createdAt)-n(a.createdAt);});
let store,serviceDate=today(),currentState={day:null,counts:{},events:[],fresh:false},historyState={events:[]},selected=null,rows=[],importRooms=null,expectedVersion=null,previewDate=null,importGeneration=0,busy=false,page='check',unwatch=()=>{},unhistory=()=>{},toastTimer;
function message(text,error=false){$('#message').textContent=text;$('#message').className=error?'error':'';$('#message').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#message').hidden=true,error?12000:5000);}
function errorMessage(e){console.error(e.code||e.message);const messages={'permission-denied':'ไม่มีสิทธิ์เข้าถึงข้อมูล กรุณาตรวจบัญชีและ Firestore Rules','auth/invalid-credential':'อีเมลหรือรหัสผ่านไม่ถูกต้อง','auth/too-many-requests':'มีการลองเข้าสู่ระบบหลายครั้ง กรุณารอสักครู่','auth/network-request-failed':'เชื่อมต่อ Firebase ไม่ได้ กรุณาตรวจอินเทอร์เน็ต','unavailable':'เชื่อมต่อฐานข้อมูลไม่ได้ กรุณาลองใหม่','auth/invalid-api-key':'Firebase API key ไม่ถูกต้อง กรุณาตรวจ firebase-config.js'};return messages[e.code]||e.message||'เกิดข้อผิดพลาด กรุณาลองใหม่';}
function failure(e){message(errorMessage(e),true);}
function connection(){const online=navigator.onLine;$('#connection').textContent=store?.local?'บันทึกในเครื่อง':store?.demo?'โหมดทดลอง':!online?'ออฟไลน์ · หยุดบันทึก':store?(currentState.fresh?'เชื่อมต่อแล้ว':'กำลังซิงก์'):'ยังไม่เข้าสู่ระบบ';$('#banner').hidden=!!store?.local||(online&&!store?.demo);$('#banner').textContent=store?.demo?'โหมดทดลอง · ข้อมูลสมมติอยู่ในแท็บนี้ ไม่ส่งไป Firebase':!online?'อินเทอร์เน็ตขาดหาย กรุณารอเชื่อมต่อก่อนบันทึก':'';if($('#save-entry')){$('#save-entry').disabled=busy||(!store.demo&&!store.local&&(!online||!currentState.fresh));$('#save-entry').textContent=busy?'กำลังบันทึก…':selected?.expected.pkg==='RO'?($('#payment-dialog').open?'ชำระแล้ว · เข้าทาน':'ระบุการชำระเงิน'):($('#rb-dialog').open?'ยืนยันเข้าทาน':'ระบุจำนวนแขก');}document.querySelectorAll('#edit-form input,#edit-form select,#edit-form button,#history-body button').forEach(b=>b.disabled=busy);$('#open-walkin').disabled=busy;document.querySelectorAll('#walkin-form input,#walkin-form select,#walkin-form button').forEach(b=>b.disabled=busy);$('#cancel-rb').disabled=busy;$('#cancel-payment').disabled=busy;$('#room').disabled=busy;document.querySelectorAll('#room-keypad button,[data-building],#search-room').forEach(b=>b.disabled=busy);document.querySelectorAll('#entry-form input,#entry-form select,#entry-form button:not(#save-entry)').forEach(b=>b.disabled=busy);if(!busy&&$('#pax')){const n=Number($('#pax').value);$('#pax-minus').disabled=n<=1;$('#pax-plus').disabled=false;}if(!busy&&$('#edit-dialog').open)syncEdit();}
function requireOnline(){if(!store?.demo&&!store?.local&&!navigator.onLine)throw new Error('กรุณาเชื่อมต่ออินเทอร์เน็ตก่อนบันทึก');}
function clearGuest(){closePayment();closeGuestCount();selected=null;$('#guest').innerHTML='<div class="guest-wait"><div class="waiting-number">— — —</div><h2>รอเลขห้อง</h2><p>กรอกครบ 3 หลัก ระบบจะแสดงชื่อ<br>สิทธิ์อาหารเช้า และจำนวนผู้พัก</p></div>';}
function activate(s){document.body.classList.remove('reception-focus');$('#focus-mode').setAttribute('aria-pressed','false');$('#focus-mode').textContent='โหมดรับลูกค้า';$('#last-success').hidden=true;$('#room').value='';updateRoomDescription();unwatch();unhistory();store=s;clearGuest();currentState={day:null,counts:{},events:[],fresh:false};$('#gate').hidden=!!s;$('#workspace').hidden=!s;$('#logout').hidden=!s;$('#account').textContent=s?(s.local?'เครื่องนี้ · ผู้ดูแล':s.user.email+' · '+s.user.role):'';$('#backup-panel').hidden=!s?.local;$('#local-backup-reminder').hidden=!s?.local;if(!s){connection();return;}$('#admin-only').hidden=s.user.role==='admin';$('#import-controls').hidden=s.user.role!=='admin';serviceDate=today();$('#import-date').value=serviceDate;$('#pdf-date').value=serviceDate;$('#history-date').value=serviceDate;document.dispatchEvent(new Event('laya-session-change'));subscribe();connection();}
function subscribe(){unwatch();unhistory();$('#service-date').textContent=serviceDate;unwatch=store.watch(serviceDate,state=>{currentState=state;renderDaily();refreshBackupStatus();if($('#history-date').value===serviceDate){historyState=state;renderHistory();}connection();},failure);watchHistory();}
function watchHistory(){unhistory();historyState={events:[]};renderHistory();if(store&&$('#history-date').value===serviceDate){historyState=currentState;renderHistory();}else if(store&&$('#history-date').value)unhistory=store.watch($('#history-date').value,state=>{historyState=state;renderHistory();},failure);}
function renderDaily(){const d=currentState.day,events=currentState.events;$('#roster-status').textContent=d&&!d.walkinOnly?Object.keys(d.rooms).length+' ห้อง · ข้อมูลวันนี้':'ยังไม่มีรายงานของวันนี้';$('#total').textContent=events.reduce((s,e)=>s+e.pax,0);for(const pkg of ['RB','RO'])$('#'+pkg.toLowerCase()+'-total').textContent=events.filter(e=>e.pkg===pkg).reduce((s,e)=>s+e.pax,0)+' คน';$('#revenue').textContent=money(events.reduce((s,e)=>s+e.amount,0));$('#walkin-total').textContent=events.filter(e=>e.pkg==='WALKIN').reduce((n,e)=>n+e.pax,0)+' คน';const pending=events.filter(e=>e.paymentStatus==='pending');$('#pending-total').textContent=pending.reduce((n,e)=>n+e.pax,0)+' คน · '+money(pending.reduce((n,e)=>n+e.dueAmount,0));$('#pending-shortcut').disabled=!pending.length;$('#recent').className=events.length?'':'empty';$('#recent').innerHTML=events.length?sortEvents(events).slice(0,7).map(e=>'<div class="entry"><div><strong>'+esc(eventRoom(e))+' · '+e.pax+' คน</strong><small>'+e.pkg+' · '+(e.pkg!=='RB'?(e.paymentStatus==='pending'?'รอชำระ '+money(e.dueAmount):'ชำระ '+money(e.amount)):'รวมอาหารเช้า')+'</small></div><div class="entry-right"><small>'+time(e.createdAt)+'</small><small>'+(e.pkg==='WALKIN'?'':'ตึก ')+eventBuilding(e)+'</small></div></div>').join(''):'ยังไม่มีรายการ';if(selected){const count=currentState.counts[selected.room]?.count||0;const el=$('#live-count');if(el)el.textContent=count;const remaining=$('#live-remaining');if(remaining)remaining.textContent=roomBalance(currentState.day?.rooms[selected.room]?.pax||0,count);}}
let receptionBuilding='5',resetBuilding=()=>{};
function receptionNumber(value){
 const raw=String(value).trim().toUpperCase();

 if(!/^\d{3}$/.test(raw))throw new Error('กรอกเลขห้อง 3 หลักของตึก '+buildings[receptionBuilding]);
 try{return roomNumber(receptionBuilding+raw);}catch{throw new Error(receptionBuilding==='5'?'ชั้น L ใช้เลข 001–012 เท่านั้น':'เลขห้องตึกนี้ต้องเริ่มที่ชั้น 1');}
}
function displayInput(room){return room.slice(1);}
function findRoom(){
 if(busy)return;rollover();clearGuest();
 try{
  if(!currentState.day||currentState.day.walkinOnly)throw new Error('ยังไม่มีรายงานของวันนี้ กรุณาให้ผู้ดูแลนำเข้าข้อมูลก่อน');
  if(!store.demo&&!store.local&&!currentState.fresh)throw new Error('กำลังรอข้อมูลล่าสุด กรุณาตรวจอินเทอร์เน็ต');
  const room=receptionNumber($('#room').value);$('#room').value=displayInput(room);updateRoomDescription();
  const r=currentState.day.rooms[room];if(!r)throw new Error('ไม่พบห้อง '+room+' ในรายงานวันนี้ กรุณาตรวจสอบกับ Front Office');
  if(!['RO','RB'].includes(r.pkg)){
   $('#guest').innerHTML='<div class="guest-state hold"><span class="state-label">รอตรวจสอบข้อมูล</span><div class="guest-room">'+(room.startsWith('50')?'DL'+room.slice(2)+' / '+room:room)+'</div><p>'+(r.detectedPkg?'อ่านสิทธิ์ '+esc(r.detectedPkg)+' แล้ว · กรุณาตรวจข้อมูลผู้พักในหน้านำเข้า':'ยังไม่ยืนยันสิทธิ์หรือจำนวนผู้พัก')+'</p></div><div class="names">'+r.names.map(esc).join('<br>')+'</div><div class="notice">ยืนยันข้อมูลกับแขกหรือ Front Office ก่อนเปลี่ยนสิทธิ์</div><button class="primary full" type="button" id="confirm-roster-open">แก้ไขข้อมูลแขก · ยืนยัน RO / RB</button>';$('#confirm-roster-open').addEventListener('click',()=>openRosterConfirm(room));return;
  }
  selected={room,expected:structuredClone(r),id:crypto.randomUUID()};
  const count=currentState.counts[room]?.count||0,remaining=Math.max(0,r.pax-count);
  if(!remaining){
   selected=null;
   $('#guest').innerHTML='<div class="guest-state hold" role="alert" style="background:#fff0ec;border-left:5px solid #ac3429;color:#84251b"><strong>เข้าทานครบแล้ววันนี้</strong><div class="guest-room">'+room+'</div><p>เข้าทานแล้ว '+count+' คน จาก '+r.pax+' คน</p><strong>บันทึกเพิ่มไม่ได้</strong></div><div class="names">'+r.names.map(esc).join('<br>')+'</div><p>หากบันทึกผิด ให้ตรวจรายการในประวัติ / รายงาน</p>';
   return;
  }
  $('#guest').innerHTML='<div class="guest-state '+(r.pkg==='RO'?'payment':'included')+'"><div class="guest-state-top"><span class="state-label">'+(r.pkg==='RO'?'RO · ต้องชำระเงิน':'RB · รวมอาหารเช้า')+'</span><span>ตึก '+buildings[room[0]]+' · ชั้น '+(room[1]==='0'?'L':room[1])+'</span></div><div class="guest-room">'+(room.startsWith('50')?'DL'+room.slice(2)+' / '+room:room)+'</div><p>'+(r.pkg==='RO'?'เลือกชำระแล้ว หรือเข้าทานแล้วรอชำระ':'ทานอาหารเช้าได้โดยไม่ต้องชำระเพิ่ม')+'</p></div><div class="names">'+r.names.map(esc).join('<br>')+'</div><div class="occupancy"><div><small>ผู้พักตามรายงาน</small><strong>'+r.pax+' คน</strong></div><div><small>เข้าทานแล้ว</small><strong><span id="live-count">'+count+'</span> คน</strong></div><div><small>เทียบรายงาน</small><strong><span id="live-remaining">'+roomBalance(r.pax,count)+'</span></strong></div></div>'+
  ('<form id="entry-form"><label for="pax">มาทานรอบนี้กี่คน?</label><div class="pax-stepper"><button type="button" id="pax-minus" aria-label="ลดจำนวนคน">−</button><input id="pax" type="number" max="'+remaining+'" min="1" step="1" required value="1" aria-describedby="pax-hint"><button type="button" id="pax-plus" aria-label="เพิ่มจำนวนคน">+</button></div><div class="pax-quick">'+Array.from({length:Math.min(3,remaining)},(_,i)=>'<button type="button" data-pax="'+(i+1)+'" aria-pressed="'+(i===0)+'">'+(i+1)+' คน</button>').join('')+(remaining>3?'<button type="button" data-pax="'+remaining+'" aria-pressed="false">ตามรายงาน '+remaining+' คน</button>':'')+'</div><small id="pax-hint" class="hint">เลือกจำนวนคนที่มารอบนี้ บันทึกเพิ่มภายหลังได้</small>'+
  (r.pkg==='RO'?'<div class="payment-fields" hidden><div class="price-presets" role="group" aria-label="ราคาอาหารเช้าต่อคน"><span>ราคาต่อคน (บาท)</span>'+[590,350,250].map(price=>'<button type="button" data-price="'+price+'" aria-pressed="false">'+price+'</button>').join('')+'<small>เลือกราคา × จำนวนแขก หรือกรอกยอดรวมเอง</small></div><div class="form-grid"><label>ยอดอาหารเช้ารวม (บาท)<input id="amount" type="number" inputmode="decimal" min="0.01" max="1000000" step="0.01" placeholder="0.00"></label><label>วิธีชำระ<select id="method"><option value="cash">เงินสด</option><option value="card">บัตรเครดิต</option><option value="transfer">โอนเงิน</option></select></label></div></div>':'')+
  '<button id="save-entry" type="'+(r.pkg==='RO'?'button':'submit')+'" class="primary full '+(r.pkg==='RO'?'save-paid':'save-rb')+'">'+(r.pkg==='RO'?'ระบุการชำระเงิน':'ยืนยันเข้าทาน')+'</button>'+(r.pkg==='RO'?'<button id="save-pending" type="button" hidden class="pending-button full">เข้าทานแล้ว · รอชำระ</button>':'')+'</form>');
  $('#entry-form')?.addEventListener('submit',saveEntry);$('#save-pending')?.addEventListener('click',e=>saveEntry(e,'pending'));if(r.pkg==='RO')$('#save-entry')?.addEventListener('click',()=>{if(!$('#payment-dialog').open)openPayment();});
  if($('#pax')){
   let chosenPrice=null;const syncPrice=()=>{document.querySelectorAll('[data-price]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.price)===chosenPrice)));if(chosenPrice!==null){const n=Number($('#pax').value);$('#amount').value=Number.isInteger(n)&&n>0?String(chosenPrice*n):'';}};document.querySelectorAll('[data-price]').forEach(b=>b.addEventListener('click',()=>{chosenPrice=Number(b.dataset.price);syncPrice();}));$('#amount')?.addEventListener('input',()=>{chosenPrice=null;syncPrice();});
   const sync=()=>{syncPrice();const n=Number($('#pax').value);document.querySelectorAll('[data-pax]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.pax)===n)));$('#pax-minus').disabled=busy||n<=1;$('#pax-plus').disabled=busy||n>=remaining;$('#pax-hint').textContent='รอบนี้บันทึกได้สูงสุด '+remaining+' คน';};
   $('#pax-minus').addEventListener('click',()=>{$('#pax').value=Math.max(1,(Number($('#pax').value)||1)-1);sync();});
   $('#pax-plus').addEventListener('click',()=>{$('#pax').value=Math.min(remaining,(Number($('#pax').value)||1)+1);sync();});
   document.querySelectorAll('[data-pax]').forEach(b=>b.addEventListener('click',()=>{$('#pax').value=b.dataset.pax;sync();}));$('#pax').addEventListener('input',sync);$('#pax').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.repeat)e.preventDefault();});sync();
  }
  const overrideButton=document.createElement('button');overrideButton.type='button';overrideButton.className='roster-correction';overrideButton.textContent='แก้ไขชื่อ / จำนวนผู้พัก / สิทธิ์ RO–RB';overrideButton.addEventListener('click',()=>openRosterConfirm(room));$('#guest').append(overrideButton);
  connection();
 }catch(e){$('#guest').innerHTML='<div class="guest-state payment" role="alert"><span class="state-label">ตรวจสอบเลขห้อง</span><p>'+esc(errorMessage(e))+'</p></div>';}
}
function openRosterConfirm(room){
 if(busy)return;const r=currentState.day?.rooms?.[room];if(!r)return;
 $('#roster-room').textContent='ห้อง '+room+' · เข้าทานแล้ว '+(currentState.counts[room]?.count||0)+' คน';
 $('#roster-names').value=(r.names||[]).join('\n');$('#roster-pax').value=Math.max(1,r.pax||r.names?.length||1);
 $('#roster-pkg').value=['RO','RB'].includes(r.pkg)?r.pkg:(['RO','RB'].includes(r.detectedPkg)?r.detectedPkg:'');
 $('#roster-confirm-check').checked=false;$('#roster-confirm-save').disabled=false;
 $('#roster-dialog').dataset.room=room;$('#roster-dialog').dataset.snapshot=JSON.stringify(r);$('#roster-dialog').showModal();
}
$('#roster-confirm-close').addEventListener('click',()=>$('#roster-dialog').close());
$('#roster-form').addEventListener('submit',async e=>{
 e.preventDefault();if(busy)return;busy=true;$('#roster-confirm-save').disabled=true;
 try{requireOnline();const dialog=$('#roster-dialog'),room=dialog.dataset.room,expected=JSON.parse(dialog.dataset.snapshot);
 if(!$('#roster-pkg').value)throw new Error('กรุณาเลือกสิทธิ์ RO / RB หลังตรวจสอบกับแขกหรือ Front Office');
 if(!$('#roster-confirm-check').checked)throw new Error('กรุณายืนยันว่าตรวจสอบข้อมูลแล้ว');
 await store.confirmRoom(serviceDate,room,{names:$('#roster-names').value,pax:Number($('#roster-pax').value),pkg:$('#roster-pkg').value},expected);
 dialog.close();busy=false;$('#room').value=displayInput(room);findRoom();message('บันทึกข้อมูลห้อง '+room+' แล้ว · เก็บประวัติเดิมไว้');
 }catch(err){failure(err);}finally{busy=false;$('#roster-confirm-save').disabled=false;connection();}
});
function updateRoomDescription(){
 const value=$('#room').value.toUpperCase();
 let text=receptionBuilding==='5'?'D103 กด 103 · DL03 กด 003':buildings[receptionBuilding]+'103 กด 103 · หลังบันทึกจะกลับตึก D';
 try{
  if(value.length===3){
   const room=receptionNumber(value);
   text=buildings[room[0]]+(room[1]==='0'?'L'+room.slice(2):room.slice(1))+' · เลขในรายงาน '+room;
  }
 }catch(e){text=e.message;}
 $('#room-description').textContent=text;
}
function roomInputChanged(){if(busy)return;clearGuest();$('#last-success').hidden=true;updateRoomDescription();if($('#room').value.length===3)findRoom();}
function editRoom(value){if(busy)return;$('#room').value=value;roomInputChanged();if(value.length===3&&matchMedia('(max-width: 760px)').matches)$('.guest-panel').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});}
function initReception(){
 document.querySelectorAll('[data-digit]').forEach(b=>b.addEventListener('click',()=>{const raw=$('#room').value;editRoom((raw.length>=3?'':raw)+b.dataset.digit);}));
 const input=$('#room'),bar=$('.building-shortcuts');
 input.maxLength=3;input.inputMode='numeric';input.placeholder='— — —';
 bar.id='building-list';
 bar.insertAdjacentHTML('beforebegin','<button type="button" id="switch-building" aria-controls="building-list" aria-expanded="false" style="width:100%;margin:6px 0;min-height:44px;background:#173d34;color:white"></button>');
 const toggle=$('#switch-building');
 function expand(open){
  bar.style.display=open?'grid':'none';
  toggle.setAttribute('aria-expanded',String(open));
  toggle.textContent='ตึก '+buildings[receptionBuilding]+(open?' · ซ่อนตัวเลือก ▴':' · เปลี่ยนตึก ▾');
 }
 function choose(code){
  if(busy)return;
  receptionBuilding=code;
  input.value='';
  const title='ตึก '+buildings[code]+' · ใส่เลขห้อง 3 หลัก';
  $('.search-panel .reception-step span').textContent=title;
  $('label[for="room"]').textContent=title;
  document.querySelectorAll('[data-building]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.building===code)));
  expand(false);updateRoomDescription();
 }
 toggle.onclick=()=>{if(!busy)expand(toggle.getAttribute('aria-expanded')!=='true');};
 document.querySelectorAll('[data-building]').forEach(b=>b.onclick=()=>{if(!busy){clearGuest();choose(b.dataset.building);}});
 resetBuilding=()=>choose('5');
 resetBuilding();
 $('#clear-room').addEventListener('click',()=>editRoom(''));$('#backspace-room').addEventListener('click',()=>editRoom($('#room').value.slice(0,-1)));
 $('#focus-mode').addEventListener('click',()=>{const active=document.body.classList.toggle('reception-focus');$('#focus-mode').setAttribute('aria-pressed',String(active));$('#focus-mode').textContent=active?'กลับเมนูหลัก':'โหมดรับลูกค้า';});
}
async function saveEntry(e,paymentStatus='paid'){e.preventDefault();if(busy||!selected)return;if(!$('#pax').reportValidity())return;if(selected.expected.pkg==='RB'&&!$('#rb-dialog').open){openGuestCount();return;}if(selected.expected.pkg==='RO'&&!$('#payment-dialog').open){openPayment();return;}busy=true;connection();const request={...selected};try{requireOnline();if(serviceDate!==today())throw new Error('เปลี่ยนวันแล้ว กรุณาค้นหาใหม่');const pax=Number($('#pax').value),amount=request.expected.pkg==='RO'?Math.round(Number($('#amount').value)*100):0,method=request.expected.pkg==='RO'?$('#method').value:'';const pending=paymentStatus==='pending';await store.checkin(serviceDate,request.room,pax,pending?0:amount,pending?'':method,request.id,request.expected,pending?{status:'pending',dueAmount:amount}:null);$('#message').hidden=true;clearTimeout(toastTimer);busy=false;clearGuest();connection();resetBuilding();$('#last-success').textContent='✓ ห้อง '+request.room+' · บันทึก '+pax+' คนแล้ว'+(paymentStatus==='pending'?' · รอชำระ':'')+' — พร้อมรับห้องถัดไป';$('#last-success').hidden=false;if(matchMedia('(pointer: fine)').matches)$('#room').focus({preventScroll:true});else{$('#room').blur();$('.search-panel').scrollIntoView({behavior:'instant',block:'start'});}}catch(err){failure(err);}finally{busy=false;connection();}}
function restorePaymentForm(){
 const form=$('#payment-body #entry-form');if(!form)return;
 if(selected){$('#guest').append(form);form.querySelector('.payment-fields').hidden=true;if(form.querySelector('#save-pending'))form.querySelector('#save-pending').hidden=true;form.querySelector('#save-entry').type='button';form.querySelector('#amount').required=false;}else form.remove();
 connection();
}
function closePayment(){if($('#payment-dialog').open)$('#payment-dialog').close();restorePaymentForm();}
function openPayment(){
 if(busy||selected?.expected.pkg!=='RO'||!$('#entry-form'))return;
 const dialog=$('#payment-dialog');if(dialog.open)return;
 $('#payment-room').textContent='ห้อง '+selected.room+' · RO';$('#payment-names').textContent=selected.expected.names.join('\n');
 $('#payment-body').append($('#entry-form'));$('#payment-body .payment-fields').hidden=false;$('#save-pending').hidden=false;$('#save-entry').type='submit';$('#amount').required=true;
 dialog.showModal();connection();$('#amount').focus();
}
function restoreGuestCountForm(){const form=$('#rb-body #entry-form');if(!form)return;if(selected)$('#guest').append(form);else form.remove();connection();}
function closeGuestCount(){if($('#rb-dialog').open)$('#rb-dialog').close();restoreGuestCountForm();}
function openGuestCount(){
 if(busy||selected?.expected.pkg!=='RB'||!$('#entry-form'))return;const dialog=$('#rb-dialog');if(dialog.open)return;
 $('#rb-room').textContent='ห้อง '+selected.room+' · RB';$('#rb-names').textContent=selected.expected.names.join('\n');
 $('#rb-remaining').textContent='ผู้พักตามรายงาน '+selected.expected.pax+' คน · เข้าทานแล้ว '+(currentState.counts[selected.room]?.count||0)+' คน · เพิ่มตามจำนวนจริงได้';
 $('#rb-body').append($('#entry-form'));dialog.showModal();connection();$('#pax').focus();$('#pax').select();
}
$('#cancel-rb').addEventListener('click',()=>{if(!busy){closeGuestCount();$('#room').focus();}});
$('#rb-dialog').addEventListener('cancel',e=>{if(busy)e.preventDefault();});
$('#rb-dialog').addEventListener('close',()=>{if($('#rb-dialog').open)return;restoreGuestCountForm();if(!busy&&selected)$('#room').focus();});
function quickEntry(){
 if(busy||!store||$('#payment-dialog').open||$('#rb-dialog').open)return;
 const raw=$('#room').value.trim();if(!raw)return;
 let room;try{room=receptionNumber(raw);}catch{findRoom();return;}
 if(selected?.room!==room)findRoom();
 if(!selected||selected.room!==room||!$('#entry-form'))return;
 if(selected.expected.pkg==='RO')openPayment();else openGuestCount();
}
$('#cancel-payment').addEventListener('click',()=>{if(!busy){closePayment();$('#room').focus();}});
$('#payment-dialog').addEventListener('cancel',e=>{if(busy)e.preventDefault();});
$('#payment-dialog').addEventListener('close',()=>{if($('#payment-dialog').open)return;restorePaymentForm();if(!busy&&selected)$('#room').focus();});
function filtered(){return sortEvents(historyState.events).filter(e=>!$('#building-filter').value||(e.pkg==='WALKIN'?$('#building-filter').value==='WALKIN':eventBuilding(e)===$('#building-filter').value));}
function renderHistory(){renderEditAudit();renderPhaseCards();renderPending();const events=filtered();$('#history-summary').innerHTML='<strong>รวม '+events.reduce((s,e)=>s+e.pax,0)+' คน</strong><span>RB '+events.filter(e=>e.pkg==='RB').reduce((s,e)=>s+e.pax,0)+' คน</span><span>RO '+events.filter(e=>e.pkg==='RO').reduce((s,e)=>s+e.pax,0)+' คน</span><span>Walk-in '+events.filter(e=>e.pkg==='WALKIN').reduce((n,e)=>n+e.pax,0)+' คน</span><span>รับชำระ '+money(events.reduce((s,e)=>s+e.amount,0))+'</span>';$('#history-body').innerHTML=events.map(e=>'<tr><td>'+time(e.createdAt)+'</td><td>'+esc(eventRoom(e))+' / '+eventBuilding(e)+'</td><td>'+e.names.map(esc).join('<br>')+'</td><td>'+e.pax+'</td><td>'+esc(e.pkg)+'</td><td>'+money(e.amount)+(e.paymentStatus==='pending'?'<br><span class="pending-text">รอชำระ '+money(e.dueAmount)+'</span>':'')+'</td><td>'+esc(e.staffEmail)+(e.updatedAt?'<br><small>แก้ไข '+time(e.updatedAt)+'</small>':'')+'</td><td><button type="button" data-edit="'+esc(e.id)+'">แก้ไข</button><button type="button" class="danger" data-cancel-entry="'+esc(e.id)+'">ยกเลิกรายการ</button></td></tr>').join('')||'<tr><td colspan="8" class="empty">ไม่พบรายการในวันที่เลือก</td></tr>';}
function currentPhaseReports(){return splitPhaseReports(historyState,$('#history-date').value);}
function renderPhaseCards(){
 $('#phase-cards').innerHTML=currentPhaseReports().map(r=>'<div class="phase-card"><div class="eyebrow">'+r.title+'</div><h3>'+r.label+'</h3><div class="phase-metrics"><div><small>ผู้พักตามรายงาน</small><strong>'+(r.hasRoster?r.rosterPax+' คน':'—')+'</strong></div><div><small>เข้าทาน</small><strong>'+r.pax+' คน</strong></div><div><small>RB / RO / Walk-in</small><strong>'+r.rb+' / '+r.ro+' / '+r.walkin+' คน</strong></div><div><small>รับเงินทั้งหมด</small><strong>'+money(r.amount)+'</strong></div></div></div>').join('');
}
$('#export-phases').addEventListener('click',async()=>{
 const b=$('#export-phases');b.disabled=true;
 try{const reports=currentPhaseReports(),X=await loadXlsx(),wb=X.utils.book_new();
  for(const r of reports){const rows=phaseSheetRows(r,time),sheet=X.utils.aoa_to_sheet(rows);sheet['!cols']=[{wch:28},{wch:15},{wch:12},{wch:38},{wch:12},{wch:10},{wch:20},{wch:16},{wch:25},{wch:20},{wch:20},{wch:20}];sheet['!merges']=[{s:{r:0,c:0},e:{r:0,c:11}},{s:{r:13,c:0},e:{r:13,c:11}}];if(r.events.length){sheet['!autofilter']={ref:'A15:L'+(15+r.events.length)};for(let row=16;row<=15+r.events.length;row++)sheet['G'+row].z='#,##0.00';}sheet.B11.z='#,##0.00';for(const col of ['B','C','D'])sheet[col+'12'].z='#,##0.00';X.utils.book_append_sheet(wb,sheet,r.title);}
  X.writeFile(wb,'LAYA_Breakfast_2_Phases_'+reports[0].date+'.xlsx');message('ดาวน์โหลดรายงานแยก Phase 1 และ Phase 2 แล้ว');
 }catch(e){failure(e);}finally{b.disabled=false;}
});
function phasePrintHTML(reports){return reports.map(r=>'<section class="phase-print-page"><div class="print-brand">LAYA · THE TASTE</div><h1>รายงานอาหารเช้า '+r.title+'</h1><p>'+r.label+' · วันที่บริการ '+esc(r.date)+'</p><div class="print-summary"><div><small>ห้องพักตามรายงาน</small><strong>'+(r.hasRoster?r.rosterRooms+' ห้อง':'ไม่มีรายงานนำเข้า')+'</strong></div><div><small>ผู้พักตามรายงาน</small><strong>'+(r.hasRoster?r.rosterPax+' คน':'—')+'</strong></div><div><small>ห้องที่เข้าทาน</small><strong>'+r.enteredRooms+' ห้อง</strong></div><div><small>เข้าทานทั้งหมด</small><strong>'+r.pax+' คน</strong></div><div><small>RB รวมอาหารเช้า</small><strong>'+r.rb+' คน</strong></div><div><small>RO เข้าทานทั้งหมด</small><strong>'+r.ro+' คน</strong></div></div><p>Walk-in รวม '+r.walkin+' คน · ชำระแล้ว '+r.walkinPaid+' คน · รอชำระ '+r.walkinPending+' คน</p><h2>สรุปตามตึก</h2><table><thead><tr><th>ตึก</th><th>ห้องพัก</th><th>ผู้พัก</th><th>เข้าทาน</th><th>RB</th><th>RO</th><th>รับเงิน (บาท)</th></tr></thead><tbody>'+r.buildings.map(x=>'<tr><td>'+x.name+'</td><td>'+(r.hasRoster?x.rosterRooms:'—')+'</td><td>'+(r.hasRoster?x.rosterPax:'—')+'</td><td>'+x.pax+'</td><td>'+x.rb+'</td><td>'+x.ro+'</td><td>'+money(x.amount)+'</td></tr>').join('')+'</tbody></table><h2>สรุปยอดรับชำระทั้งหมด</h2><table><tbody><tr><td>เงินสด</td><td>'+money(r.methods.cash)+'</td></tr><tr><td>บัตรเครดิต</td><td>'+money(r.methods.card)+'</td></tr><tr><td>โอนเงิน</td><td>'+money(r.methods.transfer)+'</td></tr><tr><th>รวมยอดรับชำระ</th><th>'+money(r.amount)+'</th></tr><tr><td>รอชำระทั้งหมด '+r.pendingPax+' คน</td><td>'+money(r.dueAmount)+'</td></tr></tbody></table><p class="print-note">ผู้พักตามรายงานอ้างอิงข้อมูลนำเข้าของวันที่เลือก ยอดเข้าทานอ้างอิงรายการที่บันทึกแล้ว<br>รายละเอียดรายห้องและเวลาเข้าทานอยู่ในรายงาน Excel ของแต่ละ Phase</p><div class="print-signatures"><span>ผู้จัดทำ ____________________</span><span>ผู้ตรวจสอบ ____________________</span></div></section>').join('');}
$('#print-phases').addEventListener('click',async()=>{$('#phase-print-pages').innerHTML=phasePrintHTML(currentPhaseReports());await document.fonts.ready;window.print();});
function invalidateImport(){importGeneration++;previewDate=null;importRooms=null;$('#commit-import').hidden=true;$('#import-preview').textContent='';}
function mappingUI(){invalidateImport();$('#mapping').hidden=false;const headers=rows[0];const aliases={room:/^(room|room\s*(no\.?|number)|เลขห้อง|ห้อง)$/i,name:/^(guest\s*name|name|ชื่อแขก|ชื่อ|ชื่อผู้พัก)$/i,pax:/^(pax|guests|adults|จำนวนผู้พัก|จำนวน|ผู้พัก)$/i,pkg:/^(package|meal\s*plan|rate\s*code|แพ็กเกจ|แพคเกจ|สถานะ)$/i};$('#map-fields').innerHTML=Object.entries({room:'เลขห้อง',name:'ชื่อแขก',pax:'จำนวนผู้พัก',pkg:'RO / RB'}).map(([key,label])=>{const match=headers.findIndex(h=>aliases[key].test(String(h).trim()));return '<label>'+label+'<select id="map-'+key+'"><option value="">— เลือกคอลัมน์ —</option>'+headers.map((h,i)=>'<option value="'+i+'" '+(i===match?'selected':'')+'>'+esc(h||'คอลัมน์ '+(i+1))+'</option>').join('')+'</select></label>';}).join('');$('#map-fields').querySelectorAll('select').forEach(x=>x.addEventListener('change',invalidateImport));}
let xlsxPromise;
async function loadXlsx(){if(window.XLSX)return window.XLSX;if(!xlsxPromise)xlsxPromise=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=new URL('./vendor/xlsx.full.min.js',import.meta.url).href;script.onload=()=>resolve(window.XLSX);script.onerror=()=>{xlsxPromise=null;reject(new Error('โหลดตัวอ่าน Excel ไม่สำเร็จ กรุณาบันทึกเป็น CSV UTF-8 แล้วลองอีกครั้ง'));};document.head.append(script);});return xlsxPromise;}
$('#file').addEventListener('change',async e=>{invalidateImport();rows=[];$('#mapping').hidden=true;const file=e.target.files[0];const generation=importGeneration;if(!file)return;let loadedRows;try{if(file.size>5*1024*1024)throw new Error('ไฟล์ต้องไม่เกิน 5 MB');if(/\.(csv|tsv)$/i.test(file.name))loadedRows=parseCSV(await file.text());else if(/\.xlsx?$/i.test(file.name)){const X=await loadXlsx();const wb=X.read(await file.arrayBuffer(),{type:'array'});loadedRows=X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,defval:'',raw:false,blankrows:false});}else throw new Error('รองรับ CSV / TSV / XLSX / XLS เท่านั้น');if(generation!==importGeneration)return;rows=loadedRows;if(rows.length<2)throw new Error('ไฟล์ต้องมีหัวคอลัมน์และข้อมูลอย่างน้อยหนึ่งแถว');mappingUI();}catch(err){failure(err);}});
$('#preview').addEventListener('click',async()=>{invalidateImport();const generation=importGeneration;try{requireOnline();const date=$('#import-date').value;if(!date)throw new Error('กรุณาเลือกวันที่');const mode=$('#row-mode').value,map={};for(const key of ['room','name','pax','pkg']){const v=$('#map-'+key).value;if(v===''&&(key!=='pax'||mode==='room'))throw new Error('กรุณาเลือกคอลัมน์ให้ครบ');map[key]=Number(v);}const keys=mode==='room'?['room','name','pax','pkg']:['room','name','pkg'];if(new Set(keys.map(k=>map[k])).size!==keys.length)throw new Error('กรุณาเลือกคอลัมน์แต่ละประเภทไม่ซ้ำกัน');const result=buildRoster(rows,map,mode);if(!Object.keys(result.rooms).length&&!result.errors.length)throw new Error('ไม่พบห้องที่นำเข้าได้');if(result.errors.length){$('#import-preview').innerHTML='<div class="error">พบ '+result.errors.length+' จุดที่ต้องแก้ก่อนนำเข้า\n'+result.errors.slice(0,30).map(esc).join('\n')+'</div>';return;}const old=await store.getDay(date);if(generation!==importGeneration)return;previewDate=date;expectedVersion=old?.version||null;importRooms=result.rooms;const values=Object.values(importRooms);$('#import-preview').innerHTML='<div class="preview-count success">ห้องพักที่นำเข้า '+values.length+' ห้อง · ผู้พัก '+values.reduce((s,r)=>s+r.pax,0)+' คน</div>'+(result.skipped.length?'<div class="notice">ตัดห้องที่ไม่ใช่ตึก A–D ออก '+result.skipped.length+' แถว (ไม่รวมในจำนวนห้องและผู้พัก)'+(result.skipped.length<=15?'<br>'+result.skipped.map(x=>'แถว '+x.row+': '+esc(x.room)).join(', '):'')+'</div>':'')+(old?'<div class="notice">มีข้อมูลวันที่ '+esc(date)+' อยู่แล้ว การยืนยันจะแทนที่รายชื่อผู้พักของวันนี้ โดยคงประวัติการเข้าทานทั้งหมดไว้ ห้องที่หายไปจะค้นหาไม่ได้</div>':'')+'<div class="table-wrap"><table><thead><tr><th>ห้อง</th><th>ชื่อ</th><th>คน</th><th>สิทธิ์</th></tr></thead><tbody>'+values.slice(0,20).map(r=>'<tr><td>'+r.room+'</td><td>'+r.names.map(esc).join('<br>')+'</td><td>'+r.pax+'</td><td>'+r.pkg+'</td></tr>').join('')+'</tbody></table></div><p class="hint">แสดงตัวอย่างสูงสุด 20 ห้อง · วันที่นำเข้า '+esc(date)+'</p>';$('#commit-import').hidden=false;}catch(e){failure(e);}});
$('#commit-import').addEventListener('click',async()=>{if(!importRooms)return;const b=$('#commit-import');b.disabled=true;try{requireOnline();const date=previewDate,roomsToSave=importRooms,versionToSave=expectedVersion;if(!date||!roomsToSave)return;if(!confirm('ยืนยันนำเข้าข้อมูล '+Object.keys(roomsToSave).length+' ห้อง สำหรับวันที่ '+date+'?'))return;await store.importDay(date,roomsToSave,versionToSave);message('นำเข้าข้อมูลสำเร็จ');invalidateImport();clearGuest();}catch(e){failure(e);}finally{b.disabled=false;}});
for(const id of ['import-date','row-mode'])$('#'+id).addEventListener('change',invalidateImport);
$('#search').addEventListener('submit',e=>{e.preventDefault();quickEntry();});$('#room').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();if(!e.repeat)quickEntry();}});$('#room').addEventListener('input',roomInputChanged);initReception();
$('#history-date').addEventListener('change',watchHistory);$('#building-filter').addEventListener('change',renderHistory);
$('#export').addEventListener('click',()=>{const data=[['Date','Time (Bangkok)','Room','Building','Guest Names','Pax','Package','Amount THB','Method','Staff','Payment Status','Due THB','Paid Time (Bangkok)'],...filtered().map(e=>[$('#history-date').value,time(e.createdAt),eventRoom(e),eventBuilding(e),e.names.join(' / '),e.pax,e.pkg,(e.amount/100).toFixed(2),e.method,e.staffEmail,e.paymentStatus==='pending'?'PENDING':e.pkg!=='RB'?'PAID':'INCLUDED',((e.dueAmount||0)/100).toFixed(2),e.settledAt?time(e.settledAt):e.pkg!=='RB'&&e.paymentStatus!=='pending'?time(e.createdAt):''])];const url=URL.createObjectURL(new Blob([csvString(data)],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='Breakfast_'+$('#history-date').value+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
document.querySelectorAll('[data-page]').forEach(b=>b.addEventListener('click',()=>{page=b.dataset.page;document.querySelectorAll('[data-page]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));for(const p of ['check','import','history'])$('#page-'+p).hidden=p!==page;}));
$('#demo').addEventListener('click',()=>activate(demoStore()));$('#logout').addEventListener('click',async()=>{try{await store.logout();activate(null);}catch(e){failure(e);}});
function rollover(){if(store&&serviceDate!==today()){serviceDate=today();clearGuest();$('#room').value='';$('#history-date').value=serviceDate;$('#import-date').value=serviceDate;invalidateImport();currentState={day:null,counts:{},events:[],fresh:false};subscribe();message('เปลี่ยนวันบริการแล้ว กรุณาตรวจรายงานของวันนี้');}}
window.addEventListener('online',connection);window.addEventListener('offline',connection);document.addEventListener('visibilitychange',()=>{rollover();connection();});setInterval(rollover,15000);
mountPdfWorkflow({getStore:()=>store,notify:message,onImported:()=>{clearGuest();invalidateImport();}});

let notebookStore;
async function startLocal(){try{notebookStore ||= await localStore();activate(notebookStore);refreshBackupStatus();}catch(e){$('#gate-error').textContent='เปิดข้อมูลในเครื่องไม่สำเร็จ: '+errorMessage(e);}}
$('#start-local').addEventListener('click',startLocal);
function download(text,name,type='application/json'){const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
const automaticBackup=createAutoBackup({getStore:()=>store,download,notify:message,onStatus:text=>{$('#backup-status').textContent=text;$('#folder-backup-status').textContent=text;$('#local-backup-reminder').classList.remove('backup-dirty');}});
async function refreshBackupStatus(){if(!store?.local)return;try{const s=await store.status();$('#backup-total').textContent=s.days+' วัน · '+s.events+' รายการเข้าทาน';automaticBackup.schedule();}catch(e){failure(e);}}
async function manageDay(mode){if(busy||!store?.local)return;const date=$('#history-date').value;if(!date)return;const title=mode==='counts'?'ล้างยอดเข้าทานและยอดรับเงิน โดยเก็บรายชื่อห้องไว้':'ลบรายชื่อห้องและประวัติเข้าทานทั้งหมด';if(!confirm(title+' สำหรับวันที่ '+date+'? วันอื่นจะไม่ถูกเปลี่ยน ระบบจะสำรองไฟล์ก่อนดำเนินการ'))return;busy=true;connection();$('#reset-day-counts').disabled=true;$('#delete-day-all').disabled=true;try{const s=store,saved=await s.exportBackup();if(!JSON.parse(saved.text).state.days[date])throw new Error('ไม่มีข้อมูลในวันที่เลือก');await automaticBackup.archive(saved,mode==='counts'?'Reset_'+date:'Delete_'+date);await s.resetDay(date,mode,saved.revision);clearGuest();$('#room').value='';$('#last-success').hidden=true;updateRoomDescription();invalidateImport();document.dispatchEvent(new Event('laya-session-change'));refreshBackupStatus();message(mode==='counts'?'ล้างยอดวันที่ '+date+' แล้ว พร้อมนับใหม่':'ลบข้อมูลวันที่ '+date+' แล้ว');}catch(e){failure(e);}finally{busy=false;connection();$('#reset-day-counts').disabled=false;$('#delete-day-all').disabled=false;}}
$('#reset-day-counts').addEventListener('click',()=>manageDay('counts'));
$('#delete-day-all').addEventListener('click',()=>manageDay('all'));
let restoreDraft=null;
$('#restore-file').addEventListener('change',async e=>{restoreDraft=null;$('#confirm-restore').hidden=true;$('#restore-preview').textContent='';const file=e.target.files[0];if(!file||!store?.local)return;try{if(file.size>100*1024*1024)throw new Error('ไฟล์สำรองต้องไม่เกิน 100 MB');const payload=await readBackup(await file.text());const current=await store.exportBackup();restoreDraft={payload,current};const dates=Object.keys(payload.state.days).sort();$('#restore-preview').textContent='ไฟล์ '+file.name+' · '+dates.length+' วัน · '+Object.values(payload.state.days).reduce((n,x)=>n+x.events.length,0)+' รายการ · '+(dates.length?dates[0]+' ถึง '+dates.at(-1):'ไม่มีข้อมูล')+' — การกู้คืนจะแทนที่ข้อมูลทั้งหมดในเครื่อง';$('#confirm-restore').hidden=false;}catch(e){failure(e);}});
$('#confirm-restore').addEventListener('click',async()=>{if(!restoreDraft||busy)return;const draft=restoreDraft;if(!confirm('กู้คืนและแทนที่ข้อมูลทั้งหมดตามไฟล์ที่ตรวจแล้ว? ระบบจะจัดเตรียมไฟล์ข้อมูลปัจจุบันให้ก่อนแทนที่'))return;busy=true;connection();$('#confirm-restore').disabled=true;try{await automaticBackup.archive(draft.current,'Restore');await store.restoreBackup(draft.payload,draft.current.revision);restoreDraft=null;$('#confirm-restore').hidden=true;$('#restore-file').value='';$('#restore-preview').textContent='กู้คืนสำเร็จ กรุณาตรวจรายงานและสำรองข้อมูลอีกครั้ง';clearGuest();$('#room').value='';updateRoomDescription();invalidateImport();document.dispatchEvent(new Event('laya-session-change'));refreshBackupStatus();message('กู้คืนข้อมูลสำเร็จ');}catch(e){failure(e);}finally{busy=false;connection();$('#confirm-restore').disabled=false;}});
let offlineReady=false;
function showOfflineStatus(){ $('#offline-status').textContent=offlineReady?'พร้อมเปิดใช้งานออฟไลน์บนเครื่องนี้':'กำลังเตรียมไฟล์สำหรับเปิดออฟไลน์…'; }
await startLocal();
(async()=>{if('serviceWorker' in navigator){try{const reg=await navigator.serviceWorker.register('./sw.js');await navigator.serviceWorker.ready;const check=()=>{const worker=reg.active;if(worker){worker.postMessage('STATUS');}};navigator.serviceWorker.addEventListener('message',e=>{if(e.data==='OFFLINE_READY'){offlineReady=true;showOfflineStatus();}});check();navigator.serviceWorker.addEventListener('controllerchange',check);showOfflineStatus();}catch(e){$('#offline-status').textContent='ยังไม่พร้อมเปิดออฟไลน์ กรุณาเปิดผ่าน GitHub Pages และลองใหม่';}}
else $('#offline-status').textContent='เบราว์เซอร์นี้ไม่รองรับการเปิดเว็บออฟไลน์';})();

// Fit only reception on laptops. Import/history keep their normal page layout.
let receptionFitFrame=0;
function fitReception(){
 cancelAnimationFrame(receptionFitFrame);
 receptionFitFrame=requestAnimationFrame(()=>{
  const active=page==='check'&&!$('#workspace').hidden&&matchMedia('(min-width:761px)').matches;
  document.body.classList.toggle('reception-page',active);
  const main=document.querySelector('main');main.style.zoom='1';main.style.width='';main.style.maxWidth='';
  for(const dialog of [$('#rb-dialog'),$('#payment-dialog'),$('#settlement-dialog'),$('#walkin-dialog'),$('#edit-dialog')]){dialog.style.zoom='1';if(active&&dialog.open){const height=dialog.getBoundingClientRect().height;dialog.style.zoom=String(Math.min(1,(innerHeight-32)/Math.max(1,height)));}}
  if(active){const other=[document.querySelector('header'),$('#banner')].reduce((n,el)=>n+el.getBoundingClientRect().height,0);const height=main.getBoundingClientRect().height;const scale=Math.min(1,Math.max(1,innerHeight-other-8)/Math.max(1,height));main.style.zoom=String(scale);main.style.width=(innerWidth-8)/scale+'px';main.style.maxWidth=1250/scale+'px';window.scrollTo(0,0);}
 });
}
new MutationObserver(fitReception).observe($('#workspace'),{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','open']});
for(const dialog of [$('#rb-dialog'),$('#payment-dialog'),$('#settlement-dialog'),$('#walkin-dialog'),$('#edit-dialog')])new MutationObserver(fitReception).observe(dialog,{childList:true,subtree:true,attributes:true,attributeFilter:['open','hidden']});
$('.reception-recent').addEventListener('toggle',fitReception);
$('#focus-mode').addEventListener('click',fitReception);
window.addEventListener('resize',fitReception);
document.fonts.ready.then(fitReception);fitReception();

let settling=null;
function renderPending(){const events=historyState.events.filter(e=>e.paymentStatus==='pending');$('#pending-list').hidden=!events.length;$('#pending-list').innerHTML='<h2>รอชำระ · '+events.reduce((n,e)=>n+e.pax,0)+' คน · '+money(events.reduce((n,e)=>n+e.dueAmount,0))+'</h2>'+events.map(e=>'<div class="pending-entry"><div><strong>'+esc(eventRoom(e))+' · '+esc(eventBuilding(e))+' · '+e.pax+' คน · '+money(e.dueAmount)+'</strong><small>'+esc(e.names.join(' / '))+' · '+time(e.createdAt)+'</small></div><button type="button" data-settle="'+esc(e.id)+'">รับเงินรายการนี้</button></div>').join('');}
$('#pending-shortcut').addEventListener('click',()=>{if(document.body.classList.contains('reception-focus'))$('#focus-mode').click();$('#history-date').value=serviceDate;watchHistory();document.querySelector('[data-page="history"]').click();});
$('#pending-list').addEventListener('click',e=>{const b=e.target.closest('[data-settle]');if(!b||busy)return;const item=historyState.events.find(x=>x.id===b.dataset.settle&&x.paymentStatus==='pending');if(!item)return;settling={date:$('#history-date').value,id:item.id};$('#settlement-info').textContent='วันที่ '+settling.date+' · '+eventRoom(item)+' · '+eventBuilding(item)+' · '+item.pax+' คน · รับเต็มยอด '+money(item.dueAmount);$('#settlement-paid').checked=false;$('#settlement-method').value='cash';$('#settlement-dialog').showModal();});
$('#settlement-cancel').addEventListener('click',()=>{if(!busy)$('#settlement-dialog').close();});
$('#settlement-dialog').addEventListener('cancel',e=>{if(busy)e.preventDefault();});
$('#settlement-form').addEventListener('submit',async e=>{e.preventDefault();if(busy||!settling||!$('#settlement-paid').checked)return;busy=true;connection();$('#settlement-save').disabled=true;$('#settlement-cancel').disabled=true;try{requireOnline();await store.settlePayment(settling.date,settling.id,$('#settlement-method').value);$('#settlement-dialog').close();settling=null;message('รับเงินแล้ว ปิดยอดค้าง จำนวนแขกไม่เพิ่มซ้ำ');refreshBackupStatus();}catch(err){failure(err);}finally{busy=false;connection();$('#settlement-save').disabled=false;$('#settlement-cancel').disabled=false;}});

let walkinDraft=null,walkinPrice=null;
function syncWalkinPrice(){document.querySelectorAll('[data-walkprice]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.walkprice)===walkinPrice)));if(walkinPrice!==null){const n=Number($('#walkin-pax').value);$('#walkin-amount').value=Number.isSafeInteger(n)&&n>0?String(n*walkinPrice):'';}}
$('#open-walkin').addEventListener('click',()=>{if(busy||!store)return;rollover();clearGuest();$('#walkin-form').reset();walkinPrice=null;syncWalkinPrice();walkinDraft={date:serviceDate,id:crypto.randomUUID()};$('#walkin-dialog').showModal();$('#walkin-pax').focus();$('#walkin-pax').select();});
$('#walkin-cancel').addEventListener('click',()=>{if(!busy)$('#walkin-dialog').close();});
$('#walkin-dialog').addEventListener('cancel',e=>{if(busy)e.preventDefault();});
$('#walkin-dialog').addEventListener('close',()=>{walkinDraft=null;});
document.querySelectorAll('[data-walkprice]').forEach(b=>b.addEventListener('click',()=>{walkinPrice=Number(b.dataset.walkprice);syncWalkinPrice();}));$('#walkin-pax').addEventListener('input',syncWalkinPrice);$('#walkin-amount').addEventListener('input',()=>{walkinPrice=null;syncWalkinPrice();});
async function saveWalkin(e,paymentStatus='paid'){e.preventDefault();if(busy||!walkinDraft||!$('#walkin-form').reportValidity())return;const draft={...walkinDraft};busy=true;connection();try{requireOnline();await store.walkin(draft.date,{id:draft.id,name:$('#walkin-name').value,phase:Number($('#walkin-phase').value),pax:Number($('#walkin-pax').value),amount:Math.round(Number($('#walkin-amount').value)*100),method:$('#walkin-method').value,paymentStatus});$('#walkin-dialog').close();$('#last-success').textContent='✓ บันทึก Walk-in แล้ว · '+(paymentStatus==='pending'?'รอชำระ':'ชำระแล้ว');$('#last-success').hidden=false;refreshBackupStatus();$('#room').value='';updateRoomDescription();}catch(err){failure(err);}finally{busy=false;connection();}}
$('#walkin-form').addEventListener('submit',saveWalkin);$('#walkin-pending').addEventListener('click',e=>saveWalkin(e,'pending'));

let editing=null;
function auditSummary(e){if(!e)return 'ยกเลิกแล้ว · ไม่นับยอด';return eventRoom(e)+' / '+eventBuilding(e)+' · '+e.names.join(' / ')+' · '+e.pax+' คน · '+e.pkg+' · '+(e.paymentStatus==='pending'?'รอชำระ '+money(e.dueAmount):'รับแล้ว '+money(e.amount))+(e.method?' · '+({cash:'เงินสด',card:'บัตรเครดิต',transfer:'โอนเงิน'}[e.method]||e.method):'');}
function rosterAuditSummary(room,r){return room+' · '+r.names.join(' / ')+' · '+r.pax+' คน · '+r.pkg;}
function renderEditAudit(){const rosterChanges=(historyState.rosterAudit||[]).map(a=>({action:'roster',at:a.at,staffEmail:a.staffEmail,before:a.before,after:a.after,room:a.room}));const list=[...(historyState.audit||[]),...rosterChanges].sort((a,b)=>new Date(a.at)-new Date(b.at));$('#edit-audit').hidden=!list.length;$('#edit-audit-body').innerHTML=[...list].reverse().map(a=>'<article><strong>'+({edit:'แก้ไข',cancel:'ยกเลิกรายการ',settle:'รับชำระยอดค้าง',roster:'ยืนยันข้อมูลแขก'}[a.action]||a.action)+' · '+esc(new Date(a.at).toLocaleString('th-TH',{timeZone:'Asia/Bangkok'}))+'</strong><small> · '+esc(a.staffEmail)+'</small><p>ก่อน: '+esc(a.action==='roster'?rosterAuditSummary(a.room,a.before):auditSummary(a.before))+'</p><p>หลัง: '+esc(a.action==='roster'?rosterAuditSummary(a.room,a.after):auditSummary(a.after))+'</p></article>').join('');}
function syncEdit(){if(!editing)return;let pkg=editing.expected.pkg;if(pkg!=='WALKIN'){try{const r=editing.roster?.rooms[roomNumber($('#edit-room').value)];if(!r||!['RB','RO'].includes(r.pkg))throw new Error();pkg=r.pkg;$('#edit-guest').textContent=r.names.join('\n')+' · '+pkg;}catch{$('#edit-guest').textContent='เลือกห้องที่มี RO/RB ในรายงานวันนั้น';}}
 const rb=pkg==='RB';$('#edit-payment').hidden=rb;$('#edit-amount').required=!rb;$('#edit-amount').disabled=rb;$('#edit-status').disabled=rb;$('#edit-method').disabled=rb||$('#edit-status').value==='pending';}
$('#history-body').addEventListener('click',async e=>{const button=e.target.closest('[data-edit],[data-cancel-entry]');if(!button||busy)return;const id=button.dataset.edit||button.dataset.cancelEntry,event=historyState.events.find(x=>x.id===id);if(!event)return;const date=$('#history-date').value,expected=structuredClone(event);
 if(button.dataset.cancelEntry){if(!confirm('ยกเลิก '+eventRoom(event)+' · '+event.pax+' คน วันที่ '+date+'? ยอดคนและเงินของรายการนี้จะถูกหักออก โดยเก็บข้อมูลไว้ในประวัติการแก้ไข'))return;busy=true;connection();try{await store.cancelEvent(date,id,expected);refreshBackupStatus();message('ยกเลิกรายการแล้ว ปรับยอดคนและเงินแล้ว');}catch(err){failure(err);}finally{busy=false;connection();}return;}
 editing={date,id,expected,roster:structuredClone(historyState.day)};$('#edit-info').textContent='วันที่ '+date+' · บันทึกเดิม '+time(event.createdAt);const walk=event.pkg==='WALKIN';$('#edit-room-label').hidden=walk;$('#edit-name-label').hidden=!walk;$('#edit-phase-label').hidden=!walk;$('#edit-room').value=event.room;$('#edit-name').value=walk&&event.names[0]!=='Walk-in'?event.names.join(' / '):'';$('#edit-phase').value=String(event.phase||1);$('#edit-pax').value=event.pax;$('#edit-status').value=event.paymentStatus==='pending'?'pending':'paid';$('#edit-amount').value=((event.paymentStatus==='pending'?event.dueAmount:event.amount)/100).toFixed(2);$('#edit-method').value=event.method||'cash';$('#edit-guest').textContent=walk?'Walk-in':event.names.join('\n');syncEdit();$('#edit-dialog').showModal();$('#edit-pax').focus();$('#edit-pax').select();
});
$('#edit-room').addEventListener('input',syncEdit);$('#edit-status').addEventListener('change',syncEdit);
$('#edit-close').addEventListener('click',()=>{if(!busy)$('#edit-dialog').close();});$('#edit-dialog').addEventListener('cancel',e=>{if(busy)e.preventDefault();});$('#edit-dialog').addEventListener('close',()=>{editing=null;});
$('#edit-form').addEventListener('submit',async e=>{e.preventDefault();if(busy||!editing)return;const draft=editing,input={room:$('#edit-room').value,name:$('#edit-name').value,phase:Number($('#edit-phase').value),pax:Number($('#edit-pax').value),amount:Math.round(Number($('#edit-amount').value)*100),method:$('#edit-method').value,paymentStatus:$('#edit-status').value};busy=true;connection();try{await store.editEvent(draft.date,draft.id,input,draft.expected);$('#edit-dialog').close();refreshBackupStatus();message('บันทึกการแก้ไขแล้ว ยอดคนและเงินปรับตามรายการใหม่');}catch(err){failure(err);}finally{busy=false;connection();}});



