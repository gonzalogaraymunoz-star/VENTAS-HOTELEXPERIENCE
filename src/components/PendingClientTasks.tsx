import {useEffect,useMemo,useState} from 'react';
import {ArrowLeft,ArrowUpRight,BellRing,CalendarDays,CheckCircle2,ChevronRight,RefreshCw,Search,X} from 'lucide-react';
import {supabase} from '../lib/supabase';
import './PendingClientTasks.css';
import './PendingClientTasksV2.css';

type PendingTask={
  task_key:string;app_scope:'sales'|'operations'|string;lead_id:string;lead_code:string;
  lead_service_id?:string|null;service_code?:string|null;priority:string;title:string;detail:string;sort_order:number;
  pax_name?:string|null;checkin?:string|null;itinerary_start?:string|null;hotel_name?:string|null;identity_unverified?:boolean;service_date?:string|null;requested_at?:string|null;
};

// Calendar-day grace period, shared by the list and all active counters.
const HISTORICAL_GRACE_DAYS=7;
const santiagoDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
function dayNumber(value:string){return Date.parse(value.slice(0,10)+'T00:00:00Z')/86400000}
function isHistorical(lastDate:string|null|undefined,today:string){
  return !!lastDate&&dayNumber(today)-dayNumber(lastDate)>HISTORICAL_GRACE_DAYS;
}

const priorityWeight:Record<string,number>={Alta:0,Media:1,Baja:2};
type ReservationMeta={id:string;codigo:string;reserva?:string|null;reservation_reference?:string|null;checkin?:string|null;created_at?:string|null;hotel_partners?:{name?:string;partner_type?:string}|null;paxName?:string|null};
type Signal='red'|'yellow'|'green'|'unknown';
const signalLabels:Record<Signal,string>={red:'Urgente',yellow:'Pendiente',green:'Hecho',unknown:'Sin verificar'};
const signalColors:Record<Signal,string>={red:'#b91c1c',yellow:'#a16207',green:'#15803d',unknown:'#64748b'};
const signalRank:Record<Signal,number>={red:0,yellow:1,unknown:2,green:3};
function validDay(value?:string|null){return !!value&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(dayNumber(value))}
function reservationSignal(rows:PendingTask[],arrival:string|null,cut:string|null,today:string):Signal{
  if(rows.some(r=>r.priority==='Alta'))return 'red';
  if(!rows.length)return validDay(cut)&&validDay(arrival)?'green':'unknown';
  const a=validDay(arrival)?dayNumber(arrival!)-dayNumber(today):null;
  const c=validDay(cut)?dayNumber(cut!)-dayNumber(today):null;
  if((a!==null&&a<=3)||(c!==null&&c<0))return 'red';
  if(a===null||c===null||rows.some(r=>!['Media','Baja'].includes(r.priority)))return 'unknown';
  return 'yellow';
}
async function readAll<T>(load:(from:number,to:number)=>PromiseLike<{data:T[]|null;error:unknown}>):Promise<T[]>{
  const result:T[]=[];
  const size=200;
  for(let from=0;;from+=size){
    const {data,error}=await load(from,from+size-1);
    if(error||!data)throw Error('Consulta incompleta');
    result.push(...data);
    if(data.length<size)return result;
  }
}

function salesStepFor(taskKey:string){
  if(taskKey.startsWith('sales_missing_name:')||taskKey.startsWith('sales_missing_contact:'))return 1;
  if(taskKey.startsWith('sales_missing_stay:'))return 0;
  if(
    taskKey.startsWith('sales_no_product:')||taskKey.startsWith('sales_service_date:')||
    taskKey.startsWith('sales_service_price:')||taskKey.startsWith('sales_participants:')||
    taskKey.startsWith('sales_quote:')||taskKey.startsWith('sales_accept:')
  )return 2;
  if(taskKey.startsWith('sales_payment:'))return 3;
  if(taskKey.startsWith('sales_itinerary:'))return 4;
  if(taskKey.startsWith('sales_complete:'))return 5;
  return 0;
}
function salesDestination(step:number){
  return ['Cotización e ingreso','Datos y pax','Carta cotización','Aceptación y pago','Itinerario cliente','Completar reserva'][step]||'Cotización e ingreso';
}
function taskDateValue(task:PendingTask){
  const value=task.service_date||task.requested_at;
  if(!value)return Number.MAX_SAFE_INTEGER;
  const date=new Date(value.includes('T')?value:value+'T12:00:00');
  const time=date.getTime();
  return Number.isFinite(time)?time:Number.MAX_SAFE_INTEGER;
}
function formatTaskDate(task:PendingTask){
  const value=task.service_date||task.requested_at;
  if(!value)return'Sin fecha';
  const date=new Date(value.includes('T')?value:value+'T12:00:00');
  if(Number.isNaN(date.getTime()))return'Sin fecha';
  return new Intl.DateTimeFormat('es-CL',{day:'2-digit',month:'short',year:'numeric'}).format(date).replace('.','');
}
function guestName(value?:string|null){
  const name=value?.trim()||'';
  return !name||/^(cliente por completar|sin nombre|por completar|LAM-|FAU-|F360-)/i.test(name)?'':name;
}
function arrivalLabel(value?:string|null){
  if(!value||!/^\d{4}-\d{2}-\d{2}$/.test(value))return 'Sin fecha';
  return value.split('-').reverse().join('/');
}
function priorityClass(value:string){return String(value||'Media').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')}

export default function PendingClientTasks({scope}:{scope:'sales'|'operations'}){
  const [tasks,setTasks]=useState<PendingTask[]>([]);
  const [reservations,setReservations]=useState<ReservationMeta[]>([]);
  const [readError,setReadError]=useState(false);
  const [dashboardOpen,setDashboardOpen]=useState(false);
  const [selectedLeadCode,setSelectedLeadCode]=useState<string|null>(null);
  const [lastDates,setLastDates]=useState<Record<string,string|null>>({});
  const [today,setToday]=useState(santiagoDay);
  const [historyOpen,setHistoryOpen]=useState(false);
  const [dateWarning,setDateWarning]=useState(false);
  const [loading,setLoading]=useState(false);
  const [query,setQuery]=useState('');
  const [roomQuery,setRoomQuery]=useState('');
  const [priority,setPriority]=useState('Todos');

  async function refresh(){
    setLoading(true);
    setToday(santiagoDay());
    try{
      const base=scope==='sales'
        ?await readAll<PendingTask>((from,to)=>supabase.from('client_pending_tasks_ui').select('*').eq('app_scope',scope).order('task_key').range(from,to))
        :await readAll<PendingTask>((from,to)=>supabase.from('client_pending_tasks_ui').select('*').eq('app_scope',scope).order('task_key').range(from,to));
      const commercial=scope==='sales'?await readAll<ReservationMeta>((from,to)=>supabase.from('leads').select('id,codigo,reserva,reservation_reference,checkin,created_at,hotel_partners(name,partner_type)').or('lifecycle_stage.eq.commercial,lifecycle_stage.is.null').order('id').range(from,to) as any):[];
      const commercialById=new Map(commercial.map(row=>[row.id,row]));
      const paxRows=scope==='sales'?await readAll<{lead_id:string;full_name:string|null;is_primary:boolean|null;passenger_code:string}>((from,to)=>supabase.from('passengers').select('lead_id,full_name,is_primary,passenger_code').order('is_primary',{ascending:false,nullsFirst:true}).order('passenger_code').order('id').range(from,to)):[];
      const paxNames=new Map<string,string|null>();
      paxRows.forEach(p=>{if(commercialById.has(p.lead_id)&&!paxNames.has(p.lead_id))paxNames.set(p.lead_id,p.full_name)});
      commercial.forEach(r=>{r.paxName=paxNames.get(r.id)||null});
      const serviceIds=Array.from(new Set(base.map(task=>task.lead_service_id).filter(Boolean))) as string[];
      const leadIds=Array.from(new Set([...base.map(task=>task.lead_id),...commercial.map(row=>row.id)].filter(Boolean))) as string[];
      const [serviceResult,leadResult]=await Promise.all([
        serviceIds.length?supabase.from('lead_services').select('id,fecha_servicio,created_at').in('id',serviceIds):Promise.resolve({data:[],error:null}),
        scope==='sales'?Promise.resolve({data:commercial,error:null}):leadIds.length?supabase.from('leads').select('id,created_at').in('id',leadIds):Promise.resolve({data:[],error:null})
      ]);
      if(serviceResult.error||leadResult.error)throw Error('Consulta incompleta');
      const serviceById=new Map((serviceResult.data||[]).map((row:any)=>[row.id,row]));
      const leadById=new Map((leadResult.data||[]).map((row:any)=>[row.id,row]));
      // Fetch the actual last service for every reservation, not only services with pending tasks.
      // Undated services or query errors keep a reservation in the active review queue.
      const starts=new Map<string,string|null>();
      if(scope==='sales'){
        const results=await Promise.all(leadIds.map(async id=>{
          const [latest,undated,earliest]=await Promise.all([
            supabase.from('lead_services').select('fecha_servicio').eq('lead_id',id).not('fecha_servicio','is',null).order('fecha_servicio',{ascending:false}).limit(1).maybeSingle(),
            supabase.from('lead_services').select('id').eq('lead_id',id).is('fecha_servicio',null).limit(1),
            supabase.from('lead_services').select('fecha_servicio').eq('lead_id',id).not('fecha_servicio','is',null).order('fecha_servicio',{ascending:true}).limit(1).maybeSingle()
          ]);
          const hasUndated=!!undated.data?.length;
          const fallback=!latest.data&&!hasUndated?leadById.get(id)?.checkin:null;
          return {id,date:latest.error||undated.error||hasUndated?null:latest.data?.fecha_servicio||fallback||null,start:earliest.error||undated.error||hasUndated?null:earliest.data?.fecha_servicio||fallback||null,error:!!(latest.error||undated.error||earliest.error)};
        }));
        setLastDates(Object.fromEntries(results.map(row=>[row.id,row.date])));
        results.forEach(row=>starts.set(row.id,row.start));
        setDateWarning(results.some(row=>row.error));
      }
      setTasks(base.map(task=>{
        const service=task.lead_service_id?serviceById.get(task.lead_service_id):null;
        const lead=leadById.get(task.lead_id);
        return {...task,checkin:lead?.checkin||null,itinerary_start:starts.get(task.lead_id)||null,hotel_name:lead?.hotel_partners?.partner_type==='hotel'?lead.hotel_partners.name||null:null,identity_unverified:scope==='sales'&&(!!leadResult.error||!lead),service_date:service?.fecha_servicio||null,requested_at:service?.created_at||lead?.created_at||null};
      }));
      setReservations(commercial);
      setReadError(false);
    }catch{
      setReadError(true);
    }finally{
      setLoading(false);
    }
  }

  function openTask(task:PendingTask){
    if(scope!=='sales')return;
    const step=salesStepFor(task.task_key);
    window.dispatchEvent(new CustomEvent('link:open-pending-task',{detail:{
      leadId:task.lead_id,
      serviceId:task.lead_service_id||null,
      taskKey:task.task_key,
      title:task.title,
      detail:task.detail,
      step,
      destination:salesDestination(step),
      fromPending:true
    }}));
    setDashboardOpen(false);
    setSelectedLeadCode(null);
  }

  useEffect(()=>{
    void refresh();
    const timer=window.setInterval(()=>void refresh(),45000);
    const onFocus=()=>void refresh();
    const onOpen=()=>setDashboardOpen(true);
    const onClose=()=>setDashboardOpen(false);
    window.addEventListener('focus',onFocus);
    window.addEventListener('link:open-pending-dashboard',onOpen);
    window.addEventListener('link:close-pending-dashboard',onClose);
    return()=>{window.clearInterval(timer);window.removeEventListener('focus',onFocus);window.removeEventListener('link:open-pending-dashboard',onOpen);window.removeEventListener('link:close-pending-dashboard',onClose)};
  },[scope]);
  useEffect(()=>{document.body.classList.toggle('pending-dashboard-lock',dashboardOpen);return()=>document.body.classList.remove('pending-dashboard-lock')},[dashboardOpen]);

  const allGroups=useMemo(()=>{
    const map=new Map<string,PendingTask[]>();
    tasks.forEach(task=>map.set(task.lead_id,[...(map.get(task.lead_id)||[]),task]));
    reservations.forEach(r=>{if(!map.has(r.id))map.set(r.id,[])});
    const meta=new Map(reservations.map(r=>[r.id,r]));
    return Array.from(map.entries()).map(([leadId,rows])=>{
      const reservation=meta.get(leadId);
      const code=rows[0]?.lead_code||reservation?.codigo||leadId;
      const ordered=[...rows].sort((a,b)=>(priorityWeight[a.priority]??9)-(priorityWeight[b.priority]??9)||(a.sort_order??999)-(b.sort_order??999)||taskDateValue(a)-taskDateValue(b));
      const serviceCodes=Array.from(new Set(ordered.map(row=>row.service_code).filter(Boolean))) as string[];
      const nearest=[...ordered].sort((a,b)=>taskDateValue(a)-taskDateValue(b))[0];
      return{
        code,leadId,
        arrival:reservation?.checkin||ordered[0]?.checkin||null,
        paxName:scope==='sales'?(ordered.map(row=>guestName(row.pax_name)).find(Boolean)||guestName(reservation?.paxName)||guestName(reservation?.reservation_reference)||guestName(reservation?.reserva)||'Sin nombre'):(ordered.find(row=>row.pax_name)?.pax_name||'Cliente por completar'),
        checkin:reservation?.checkin||ordered[0]?.checkin||null,
        hotelName:ordered[0]?.hotel_name||(reservation?.hotel_partners?.partner_type==='hotel'?reservation.hotel_partners.name||null:null),
        identityUnverified:ordered.some(row=>row.identity_unverified),
        rows:ordered,
        serviceCodes,
        high:ordered.filter(row=>row.priority==='Alta').length,
        medium:ordered.filter(row=>row.priority==='Media').length,
        low:ordered.filter(row=>row.priority==='Baja').length,
        nearest
      };
    }).sort((a,b)=>(priorityWeight[a.rows[0]?.priority]??9)-(priorityWeight[b.rows[0]?.priority]??9)||taskDateValue(a.nearest)-taskDateValue(b.nearest)||a.code.localeCompare(b.code,'es'));
  },[tasks,scope,reservations]);

  const historicalGroups=useMemo(()=>scope==='sales'?allGroups.filter(group=>isHistorical(lastDates[group.leadId],today)&&group.rows.length>0):[],[scope,allGroups,lastDates,today]);
  const historicalCodes=useMemo(()=>new Set(historicalGroups.map(group=>group.code)),[historicalGroups]);
  const activeGroups=useMemo(()=>allGroups.filter(group=>scope!=='sales'||!isHistorical(lastDates[group.leadId],today)).sort((a,b)=>{
    if(scope!=='sales')return 0;
    const aSignal=readError?'unknown':reservationSignal(a.rows,a.arrival,lastDates[a.leadId]||null,today);
    const bSignal=readError?'unknown':reservationSignal(b.rows,b.arrival,lastDates[b.leadId]||null,today);
    const deadline=(g:typeof a)=>Math.min(...[g.arrival,lastDates[g.leadId]].filter(validDay).map(d=>dayNumber(d!)),Number.MAX_SAFE_INTEGER);
    return signalRank[aSignal]-signalRank[bSignal]||deadline(a)-deadline(b)||a.code.localeCompare(b.code,'es');
  }),[scope,allGroups,lastDates,today,readError]);
  const activeTasks=useMemo(()=>tasks.filter(task=>!historicalCodes.has(task.lead_code)),[tasks,historicalCodes]);
  const groups=useMemo(()=>{
    const q=query.trim().toLowerCase();
    const visible=historyOpen?[...activeGroups,...historicalGroups]:activeGroups;
    if(!q)return visible;
    return visible.filter(group=>[group.code,group.paxName,group.checkin,arrivalLabel(group.checkin),group.hotelName,...group.serviceCodes,...group.rows.flatMap(row=>[row.title,row.detail])].some(value=>String(value||'').toLowerCase().includes(q)));
  },[activeGroups,historicalGroups,historyOpen,query]);

  const selectedGroup=useMemo(()=>selectedLeadCode?allGroups.find(group=>group.code===selectedLeadCode)||null:null,[allGroups,selectedLeadCode]);
  const roomTasks=useMemo(()=>{
    if(!selectedGroup)return[];
    const q=roomQuery.trim().toLowerCase();
    return selectedGroup.rows.filter(task=>{
      if(priority!=='Todos'&&task.priority!==priority)return false;
      if(!q)return true;
      return [task.title,task.detail,task.service_code,salesDestination(salesStepFor(task.task_key))].some(value=>String(value||'').toLowerCase().includes(q));
    });
  },[selectedGroup,priority,roomQuery]);

  const priorities=['Todos','Alta','Media','Baja'];
  const highCount=activeTasks.filter(task=>task.priority==='Alta').length;

  return <>
    <button className={'pending-task-launcher '+(activeTasks.length?'has-items':'')} onClick={()=>{setSelectedLeadCode(null);setHistoryOpen(false);setQuery('');setRoomQuery('');setPriority('Todos');setDashboardOpen(true)}} title="Abrir pendientes">
      <BellRing size={18}/><span>Pendientes</span>{activeTasks.length>0&&<b>{activeTasks.length}</b>}
    </button>

    {dashboardOpen&&<section className="pending-dashboard-shell pending-dashboard-full" role="dialog" aria-modal="true" aria-label={selectedGroup?'Sala de pendientes':'Reservas con pendientes'}>
      <header className="pending-dashboard-header pending-dashboard-header-full">
        <div className="pending-dashboard-history">
          {selectedGroup?<button type="button" onClick={()=>{setSelectedLeadCode(null);setRoomQuery('');setPriority('Todos')}} title="Volver a reservas"><ArrowLeft size={18}/></button>:<span className="pending-dashboard-spacer"/>}
        </div>
        <div className="pending-dashboard-heading">
          <small>LINK VENTAS</small>
          <h2>{selectedGroup?'Sala de pendientes':'Reservas con pendientes'}</h2>
          <p>{selectedGroup?(scope==='sales'?[selectedGroup.paxName,arrivalLabel(selectedGroup.checkin),selectedGroup.hotelName||'Hotel sin registrar'].join(' · '):selectedGroup.code+' · '+selectedGroup.paxName):'Elige una reserva y entra a su sala. Cada pendiente te lleva al lugar exacto donde se resuelve.'}</p>
        </div>
        <div className="pending-dashboard-header-actions">
          <button className="pending-dashboard-refresh" type="button" onClick={()=>void refresh()}><RefreshCw size={14}/> Actualizar</button>
          <button className="pending-dashboard-close" onClick={()=>{setSelectedLeadCode(null);setDashboardOpen(false)}} aria-label="Cerrar pendientes"><X size={20}/></button>
        </div>
      </header>

      {!selectedGroup?<>
        <div className="pending-dashboard-kpis">
          <article><span>Reservas</span><strong>{activeGroups.length}</strong><small>comerciales vigentes</small></article>
          <article><span>Pendientes</span><strong>{activeTasks.length}</strong><small>acciones por resolver</small></article>
          <article><span>Alta prioridad</span><strong>{highCount}</strong><small>resolver primero</small></article>
        </div>
        <div className="pending-dashboard-toolbar pending-dashboard-toolbar-full pending-reservation-toolbar">
          <label><Search size={15}/><input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Buscar huésped, ingreso, hotel o pendiente…"/></label>
        </div>
        <div className="pending-dashboard-list pending-reservation-body">
          {scope==='sales'&&<div style={{marginBottom:12}}>
            {readError&&<p role="alert">No se pudieron verificar todos los datos. Semáforo sin verificar.</p>}
            {dateWarning&&<p role="status">Algunas fechas no pudieron verificarse; esas reservas siguen activas.</p>}
            <button type="button" className="pending-room-back" aria-expanded={historyOpen} onClick={()=>setHistoryOpen(v=>!v)}>{historyOpen?'Ocultar':'Ver'} pendientes históricos ({historicalGroups.length})</button>
            <p>Histórico: más de {HISTORICAL_GRACE_DAYS} días desde el último servicio o, si no hay servicios, desde el ingreso. Sin fecha verificable: revisar.</p>
          </div>}
          {loading&&tasks.length===0?<div className="pending-dashboard-empty">Actualizando reservas…</div>:groups.length===0?<div className="pending-dashboard-empty"><CheckCircle2 size={25}/><strong>{tasks.length?'Sin coincidencias':'Todo al día'}</strong><span>{tasks.length?'Cambia la búsqueda.':'Los nuevos pendientes comerciales aparecerán aquí automáticamente.'}</span></div>:<div className="pending-reservation-grid">
            {groups.map((group,index)=>{
              const historical=historicalCodes.has(group.code);
              const signal=readError?'unknown':reservationSignal(group.rows,group.arrival,lastDates[group.leadId]||null,today);
              return <button type="button" className="pending-reservation-card" key={group.code} onClick={()=>{setSelectedLeadCode(group.code);setRoomQuery('');setPriority('Todos')}}>
              <span className="pending-reservation-top"><span className="pending-reservation-number">{String(index+1).padStart(2,'0')}</span>{scope==='sales'&&!historical&&<span style={{display:'inline-flex',alignItems:'center',gap:6,color:signalColors[signal],fontWeight:700,fontSize:12}}><span aria-hidden="true" style={{width:10,height:10,borderRadius:'50%',background:signalColors[signal]}}/>{signalLabels[signal]}</span>}<span className="pending-reservation-summary"><b>{group.rows.length}</b><small>pendientes</small></span></span>
              <span className="pending-reservation-copy"><small>{historicalCodes.has(group.code)?'HISTÓRICO':scope==='sales'&&!lastDates[group.leadId]?'REVISAR FECHA':'RESERVA'}</small>{scope==='sales'?<><strong>{group.paxName}</strong><b>{group.identityUnverified?'Sin fecha':arrivalLabel(group.checkin)}</b><em>{group.identityUnverified?'Hotel no verificable':group.hotelName||'Hotel sin registrar'}</em></>:<><strong>{group.code}</strong><b>{group.paxName}</b>{group.serviceCodes.length>0&&<em>{group.serviceCodes.slice(0,3).join(' · ')}</em>}</>}</span>
              <span className="pending-reservation-bottom"><span className="pending-reservation-date"><CalendarDays size={13}/>{scope==='sales'?'Fecha de corte: '+(lastDates[group.leadId]?arrivalLabel(lastDates[group.leadId]):'Sin verificar'):(group.nearest?formatTaskDate(group.nearest):'Sin fecha')}</span><span className="pending-reservation-open">Abrir sala <ChevronRight size={15}/></span></span>
            </button>})}
          </div>}
        </div>
      </>:<>
        <div className="pending-room-summary">
          <button type="button" className="pending-room-back" onClick={()=>{setSelectedLeadCode(null);setRoomQuery('');setPriority('Todos')}}><ArrowLeft size={15}/> Reservas</button>
          <div className="pending-room-identity"><small>RESERVA</small>{scope==='sales'?<><strong>{selectedGroup.paxName}</strong><span>{selectedGroup.identityUnverified?'Sin fecha':arrivalLabel(selectedGroup.checkin)}</span><em>{selectedGroup.identityUnverified?'Hotel no verificable':selectedGroup.hotelName||'Hotel sin registrar'}</em></>:<><strong>{selectedGroup.code}</strong><span>{selectedGroup.paxName}</span>{selectedGroup.serviceCodes.length>0&&<em>{selectedGroup.serviceCodes.join(' · ')}</em>}</>}</div>
          <div className="pending-room-stats"><span><b>{selectedGroup.rows.length}</b><small>Total</small></span><span><b>{selectedGroup.high}</b><small>Alta</small></span><span><b>{selectedGroup.medium}</b><small>Media</small></span><span><b>{selectedGroup.low}</b><small>Baja</small></span></div>
        </div>
        <div className="pending-dashboard-toolbar pending-room-toolbar">
          <label><Search size={15}/><input value={roomQuery} onChange={event=>setRoomQuery(event.target.value)} placeholder="Buscar dentro de esta reserva…"/></label>
          <div className="pending-dashboard-priority">{priorities.map(item=><button key={item} className={priority===item?'active':''} onClick={()=>setPriority(item)}>{item}</button>)}</div>
        </div>
        <div className="pending-dashboard-list pending-room-body">
          {roomTasks.length===0?<div className="pending-dashboard-empty"><CheckCircle2 size={25}/><strong>{selectedGroup.rows.length===0?'Sin pendientes comerciales abiertos':'Sin pendientes para este filtro'}</strong><button onClick={()=>{setRoomQuery('');setPriority('Todos')}}>Mostrar todos</button></div>:<div className="pending-room-list">
            {roomTasks.map((task,index)=>{
              const step=salesStepFor(task.task_key);
              return <section role="button" tabIndex={0} key={task.task_key} onClick={()=>openTask(task)} onKeyDown={event=>{if(event.key==='Enter'||event.key===' ')openTask(task)}} className={'pending-room-task priority-'+priorityClass(task.priority)}>
                <span className="pending-room-rank">{index+1}</span>
                <span className="pending-room-task-copy">
                  <span className="pending-room-meta"><b>{task.priority}</b><small><CalendarDays size={11}/>{formatTaskDate(task)}</small>{task.service_code&&<em>{task.service_code}</em>}</span>
                  <strong>{task.title}</strong>
                  <p>{task.detail}</p>
                  <small className="pending-room-destination">Se resuelve en: <b>{salesDestination(step)}</b></small>
                </span>
                <span className="pending-room-resolve">Resolver <ArrowUpRight size={14}/></span>
              </section>
            })}
          </div>}
        </div>
      </>}
    </section>}
  </>;
}
