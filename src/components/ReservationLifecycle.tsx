import type { Lead, LeadService } from '../types';

type LifecycleLead = Lead & { quote_sent_at?: string | null; quote_accepted_at?: string | null; itinerary_sent_at?: string | null };

const tz = 'America/Santiago';
function chileDate(value?: string | null) {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const part = (name: string) => parts.find(p => p.type === name)?.value || '';
  return [part('year'), part('month'), part('day')].join('-');
}
function label(value?: string | null) {
  return chileDate(value).split('-').reverse().join('/') || 'Por verificar';
}
function status(value?: string | null) { return String(value || '').trim().toLowerCase(); }

// Read-only projection of the canonical reservation. Dates never prove execution or checkout.
export default function ReservationLifecycle({ lead, services, scope }: { lead: LifecycleLead; services: LeadService[]; scope: 'sales' | 'operations' }) {
  const rows = services.filter(service => service.lead_id === lead.id).slice().sort((a,b) => String(a.fecha_servicio || '9999').localeCompare(String(b.fecha_servicio || '9999')));
  const dates = rows.map(row => chileDate(row.fecha_servicio)).filter(Boolean).sort();
  const confirmed = rows.filter(row => ['confirmed','completed'].includes(status(row.booking_status)));
  const completed = confirmed.filter(row => status(row.estado_operacion) === 'completado');
  const cancelled = confirmed.filter(row => status(row.estado_operacion) === 'cancelado');
  const today = chileDate(new Date().toISOString());
  const checkout = chileDate(lead.checkout);
  const intakeMonth = chileDate(lead.created_at).slice(0,7);
  const accepted = Boolean(lead.quote_accepted_at);
  const sent = Boolean(lead.quote_sent_at);
  const departureText = !checkout ? 'Falta fecha de salida' : checkout > today ? 'Salida futura programada' : 'Verificar salida efectiva';
  const facts = [
    ['Ingreso comercial', label(lead.created_at)],
    ['Mes comercial', intakeMonth || 'Por verificar'],
    ['Llegada programada', label(lead.checkin)],
    ['Primer servicio registrado', label(dates[0])],
    ['Último servicio registrado', label(dates[dates.length-1])],
    ['Salida programada', label(lead.checkout)],
  ];
  return <section aria-label="Ciclo de atención" style={{border:'1px solid #d9dfdb',borderRadius:12,padding:16,background:'#fff',color:'#26332d',margin:'12px 0'}}>
    <header><small>LINK EXPERIENCE · MISMO EXPEDIENTE</small><h2 style={{margin:'6px 0'}}>Ciclo de atención</h2><p>Comercial, ejecución y postventa son tiempos independientes.</p></header>
    <dl style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(155px,1fr))',gap:12,margin:'12px 0'}}>
      {facts.map(([name,value])=><div key={name}><dt style={{fontSize:12,color:'#52625a'}}>{name}</dt><dd style={{margin:'4px 0',fontWeight:600}}>{value}</dd></div>)}
    </dl>
    <ol style={{paddingLeft:20,display:'grid',gap:8}}>
      <li><strong>Solicitud y propuesta</strong> — {accepted ? 'Aceptación registrada' : sent ? 'Envío de cotización registrado' : 'Sin evidencia de envío en la ficha'}.</li>
      <li><strong>Itinerario</strong> — {lead.itinerary_sent_at ? 'Envío registrado' : 'Sin evidencia de envío en la ficha'}.</li>
      <li><strong>Entrega a Operaciones</strong> — {confirmed.length ? confirmed.length + ' servicio(s) con confirmación registrada' : 'Sin confirmaciones en los servicios visibles'}.</li>
      <li><strong>Ejecución</strong> — {completed.length} marcado(s) Completado · {cancelled.length} marcado(s) Cancelado · {confirmed.length-completed.length-cancelled.length} sin resultado final registrado. El cierre documental debe verificarse por separado.</li>
      <li><strong>Checkout</strong> — {departureText}. La fecha prevista no acredita la salida.</li>
      <li><strong>Postventa</strong> — {scope === 'sales' ? 'Responsabilidad comercial: verificar salida y resultado, registrar satisfacción, incidencias y seguimiento.' : 'Entregar resultado e incidencias a Ventas, sin duplicar el expediente.'} No se activan mensajes ni reseñas desde esta vista.</li>
    </ol>
    {rows.length>0&&<details><summary>Servicios del expediente ({rows.length})</summary><ul style={{paddingLeft:20}}>{rows.map(row=><li key={row.id}>{label(row.fecha_servicio)} · {row.producto || 'Producto por verificar'} · {row.booking_status || 'Reserva sin estado'} · {row.estado_operacion || 'Operación sin estado'}</li>)}</ul></details>}
    <small>Lectura de estados registrados, no certifica ejecución, cobros, cierre de mes ni salida efectiva. {scope==='operations'?'Solo muestra servicios operativos visibles.':''}</small>
  </section>;
}
