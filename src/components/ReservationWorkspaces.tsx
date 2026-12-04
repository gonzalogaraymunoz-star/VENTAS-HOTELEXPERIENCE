import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, CircleDollarSign, Clock3, FileText, Search } from 'lucide-react';
import { clp } from '../lib/money';
import { updateLeadStatus } from '../lib/sales';
import { supabase } from '../lib/supabase';
import type { HotelPartner, Lead, LeadService, PaymentMovement, SellerProfile } from '../types';
import ClientIntakeEditor from './ClientIntakeEditor';
import './ReservationWorkspaces.css';

const stageOptions = ['nuevo', 'contactado', 'interesado', 'cotizando', 'propuesta', 'esperando', 'perdido', 'cancelado', 'dormido'];
const stageColumns = ['nuevo', 'contactado', 'interesado', 'cotizando', 'propuesta', 'esperando', 'confirmado', 'perdido', 'cancelado', 'dormido'];
const valueOf = (service: LeadService) => Number(service.precio_total ?? service.precio_venta ?? 0);

function paidFor(service: LeadService, payments: PaymentMovement[]) {
  const quantified = payments
    .filter(payment => payment.lead_service_id === service.id && (!payment.direction || payment.direction === 'inflow'))
    .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
  if (quantified > 0) return quantified;
  return service.estado_pago === 'Pagado' ? valueOf(service) : 0;
}
function priorityRank(value?: string | null) { return value === 'Alta' ? 0 : value === 'Media' ? 1 : value === 'Baja' ? 2 : 3; }
function flowLabel(stage?: string | null) {
  return ({
    quote_intake: '01 · Cotización e ingreso',
    data_capture: '02 · Datos y pax',
    quote_ready: '03 · Carta lista',
    quote_sent: '03 · Cotización enviada',
    accepted_payment: '04 · Aceptada / pago',
    payment_link_sent: '04 · Link de pago enviado',
    ready_to_complete: '05 · Itinerario enviado',
    completed: '06 · En Operaciones',
  } as Record<string, string>)[String(stage || '')] || '01 · Cotización e ingreso';
}

// Dashboard-only identity and arrival: never substitute the creation date.
type DashboardIdentity = { name: string; arrival: string | null; dateError: boolean };
function isDashboardTest(lead: Lead) {
  const intake = (lead as Lead & { intake_request?: { test?: unknown } | null }).intake_request;
  return intake?.test === true || /prueba/i.test(lead.canal || '') || /^prueba/i.test((lead.reserva || '').trim());
}
function dashboardGuest(value: string | null | undefined, lead: Lead) {
  const name = (value || '').trim();
  const placeholder = /^(cliente por completar|acompa[ñn]ante\s+\d+)$/i;
  if (name && !placeholder.test(name)) return name;
  const reservation = (lead.reserva || '').trim();
  if (!reservation || placeholder.test(reservation) || /^(FAU-|LAM-|SOL-|HAB-|LIN-|F360-|PRUEBA)/i.test(reservation) || reservation.toUpperCase() === (lead.codigo || '').trim().toUpperCase()) return 'Sin nombre';
  return reservation;
}
function dashboardArrival(value?: string | null) {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('/') : 'Fecha por confirmar';
}

export function ReservationDashboard({
  leads, services, payments, onNew, onEdit, onClients, onPayments, onPipeline,
}: {
  leads: Lead[]; services: LeadService[]; payments: PaymentMovement[]; onNew: () => void;
  onEdit: (leadId: string) => void; onClients: () => void; onPayments: () => void; onPipeline: () => void;
}) {
  const drafts = useMemo(() => leads
    .filter(lead => lead.estado !== 'confirmado')
    .sort((a, b) => priorityRank(a.prioridad) - priorityRank(b.prioridad) || String(a.checkin || '9999').localeCompare(String(b.checkin || '9999'))), [leads]);
  const dashboardDrafts = useMemo(() => drafts.filter(lead => !isDashboardTest(lead)), [drafts]);
  const [identities, setIdentities] = useState<Record<string, DashboardIdentity>>({});

  useEffect(() => {
    let alive = true;
    setIdentities({});
    async function loadDashboardIdentities() {
      // Bounded concurrent reads. Resolve the titular and the earliest service
      // from the database rather than the globally capped services collection.
      for (let start = 0; start < dashboardDrafts.length && alive; start += 10) {
        const results = await Promise.all(dashboardDrafts.slice(start, start + 10).map(async lead => {
          const [primary, firstService] = await Promise.all([
            supabase.from('passengers').select('full_name').eq('lead_id', lead.id).eq('is_primary', true).order('passenger_code').order('id').limit(1).maybeSingle(),
            lead.checkin ? Promise.resolve({ data: null, error: null }) :
              supabase.from('lead_services').select('fecha_servicio').eq('lead_id', lead.id).not('fecha_servicio', 'is', null).order('fecha_servicio', { ascending: true }).limit(1).maybeSingle(),
          ]);
          return [lead.id, {
            name: primary.error ? 'Nombre por verificar' : dashboardGuest(primary.data?.full_name, lead),
            arrival: lead.checkin || firstService.data?.fecha_servicio || null,
            dateError: Boolean(firstService.error),
          }] as const;
        }));
        if (alive) setIdentities(previous => ({ ...previous, ...Object.fromEntries(results) }));
      }
    }
    void loadDashboardIdentities().catch(() => {
      if (alive) setIdentities(previous => {
        const next = { ...previous };
        dashboardDrafts.forEach(lead => {
          if (!next[lead.id]) next[lead.id] = { name: 'Nombre por verificar', arrival: lead.checkin || null, dateError: !lead.checkin };
        });
        return next;
      });
    });
    return () => { alive = false; };
  }, [dashboardDrafts]);

  const confirmed = services.filter(service => ['confirmed', 'completed'].includes(String(service.booking_status)));
  const pendingCollection = Array.from(new Set(confirmed.map(service => service.lead_id))).reduce((sum, leadId) => {
    const rows = confirmed.filter(service => service.lead_id === leadId);
    const total = rows.reduce((value, service) => value + valueOf(service), 0);
    const paid = rows.reduce((value, service) => value + paidFor(service, payments), 0);
    return sum + Math.max(0, total - paid);
  }, 0);
  const operationPending = confirmed.filter(service => String(service.estado_operacion || '').toLowerCase() === 'pendiente').length;

  return <div className="screen-stack action-dashboard">
    <section className="work-hero"><div><p className="eyebrow">CENTRO DE TRABAJO</p><h1>La cotización abre el proceso.</h1><p>Cotización → datos y pax → carta → aceptación/pago → itinerario → completar reserva. Todo ocurre sobre el mismo registro.</p></div><button className="button dark big" onClick={onNew}>Nueva cotización <ArrowRight size={16}/></button></section>
    <section className="work-summary-grid">
      <button onClick={onClients} className="work-summary-card"><span><FileText size={17}/> Procesos abiertos</span><strong>{drafts.length}</strong><small>todavía no entregados a Operaciones</small><ArrowRight size={17}/></button>
      <button onClick={onPayments} className="work-summary-card"><span><CircleDollarSign size={17}/> Por cobrar</span><strong>{clp(pendingCollection)}</strong><small>reservas completadas con saldo</small><ArrowRight size={17}/></button>
      <button onClick={onPipeline} className="work-summary-card"><span><Clock3 size={17}/> En Operaciones</span><strong>{operationPending}</strong><small>servicios entregados pendientes</small><ArrowRight size={17}/></button>
    </section>
    <section className="work-panel"><header><div><p className="eyebrow">FLUJO COMERCIAL</p><h2>Continuar donde quedó cada reserva</h2></div><button onClick={onClients}>Ver todos <ArrowRight size={14}/></button></header><div className="work-list">
      {dashboardDrafts.map(lead => {
        const rows = services.filter(service => service.lead_id === lead.id && service.booking_status === 'quoted');
        const identity = identities[lead.id];
        const dateLabel = lead.checkin ? dashboardArrival(lead.checkin) : identity ? (identity.dateError ? 'Fecha por verificar' : dashboardArrival(identity.arrival)) : 'Verificando fecha…';
        return <article key={lead.id}><div className="work-row-main"><span className="work-code">{lead.codigo}</span><strong>{identity?.name || 'Verificando nombre…'}</strong><small>Ingreso: {dateLabel} · {flowLabel(lead.sales_stage)} · {lead.prioridad || 'Sin fecha'}</small></div><div className="work-row-money"><strong>{clp(rows.reduce((sum, row) => sum + valueOf(row), 0))}</strong><span>{lead.numero_pax || 1} pax · {rows.length} producto(s)</span></div><button className="button dark compact-action" onClick={() => onEdit(lead.id)}>Continuar</button></article>;
      })}
      {!dashboardDrafts.length && <div className="work-empty"><CheckCircle2 size={20}/><strong>Sin procesos abiertos.</strong><span>Las reservas completadas ya están en Operaciones.</span></div>}
    </div></section>
  </div>;
}

export function ReservationClientsWorkspace({ leads, services, hotels, sellers, onEditDraft, onOpenFicha, onUpdated }: { leads: Lead[]; services: LeadService[]; hotels: HotelPartner[]; sellers: SellerProfile[]; onEditDraft: (leadId: string) => void; onOpenFicha: (leadId?: string) => void; onUpdated: () => Promise<void>; }) {
  const [query, setQuery] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [status, setStatus] = useState('');
  const [hotelId, setHotelId] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [editingClient, setEditingClient] = useState<Lead | null>(null);
  const rows = useMemo(() => leads.filter(lead => {
    const haystack = `${lead.codigo} ${lead.reserva} ${lead.reservation_reference || ''} ${lead.servicio} ${lead.contacto} ${lead.nationality || ''} ${lead.hotel_partners?.name || ''}`.toLowerCase();
    const created = String(lead.created_at || '').slice(0, 10);
    return haystack.includes(query.toLowerCase())
      && (!fromDate || created >= fromDate)
      && (!toDate || created <= toDate)
      && (!status || String(lead.estado || '') === status)
      && (!hotelId || lead.hotel_partner_id === hotelId)
      && (!sellerId || lead.assigned_to === sellerId);
  }).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))), [leads, query, fromDate, toDate, status, hotelId, sellerId]);
  const servicesFor = (leadId: string) => services.filter(service => service.lead_id === leadId);

  return <div className="screen-stack">
    <section className="page-heading"><div><p className="eyebrow">CLIENTES</p><h1>Procesos comerciales y reservas</h1><p className="muted">Cada fila conserva la referencia, pax, productos y avance del mismo proceso. “Completar reserva” es el único handoff a Operaciones.</p></div></section>
    <div className="lf-index-filters">
      <div className="search-box"><Search size={17}/><input placeholder="Buscar código, referencia, cliente, producto, hotel…" value={query} onChange={event => setQuery(event.target.value)}/></div>
      <label>Desde<input type="date" value={fromDate} onChange={event => setFromDate(event.target.value)}/></label>
      <label>Hasta<input type="date" value={toDate} onChange={event => setToDate(event.target.value)}/></label>
      <label>Estado<select value={status} onChange={event => setStatus(event.target.value)}><option value="">Todos</option>{Array.from(new Set(leads.map(lead => lead.estado).filter(Boolean))).sort().map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <label>Hotel<select value={hotelId} onChange={event => setHotelId(event.target.value)}><option value="">Todos</option>{hotels.map(hotel => <option key={hotel.id} value={hotel.id}>{hotel.name}</option>)}</select></label>
      <label>Vendedor<select value={sellerId} onChange={event => setSellerId(event.target.value)}><option value="">Todos</option>{sellers.map(seller => <option key={seller.id} value={seller.id}>{seller.full_name || seller.email}</option>)}</select></label>
      <span>{rows.length} solicitudes</span><button className="button dark" onClick={() => onOpenFicha()}>Nueva ficha parcial</button>
    </div>
    <div className="table-shell lf-index-table-shell"><table><thead><tr><th>Ingreso</th><th>Código / referencia</th><th>Origen</th><th>Contacto</th><th>Arribo</th><th>Flujo</th><th>Productos</th><th>Total</th><th>Estado</th><th>Acción</th></tr></thead><tbody>{rows.map(lead => {
      const leadServices = servicesFor(lead.id);
      const confirmed = lead.estado === 'confirmado' || leadServices.some(service => ['confirmed', 'completed'].includes(String(service.booking_status)));
      return <tr key={lead.id}><td>{lead.created_at ? new Date(lead.created_at).toLocaleDateString('es-CL') : 'Sin fecha'}<small>{lead.created_at ? new Date(lead.created_at).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }) : ''}</small></td><td><strong>{lead.codigo}</strong><small>{lead.reservation_reference || (confirmed ? 'Reserva confirmada' : 'Referencia pendiente')}</small></td><td>{lead.hotel_partners?.name || lead.canal || '—'}</td><td>{lead.contacto || 'Por completar'}<small>{lead.nationality || 'Nacionalidad pendiente'}</small></td><td>{lead.checkin || 'Por definir'}<small>{lead.stay_days != null ? `${lead.stay_days} días · ${lead.numero_pax || 1} pax` : `${lead.numero_pax || 1} pax`}</small></td><td><small>{flowLabel(confirmed ? 'completed' : lead.sales_stage)}</small></td><td>{leadServices.length}<small>{lead.servicio || 'Sin detalle'}</small></td><td>{clp(leadServices.reduce((sum, service) => sum + valueOf(service), 0))}</td><td><span className={`status status-${String(lead.estado || '').toLowerCase()}`}>{lead.estado}</span></td><td><div className="lf-index-row-actions"><button className="button ghost" onClick={() => onOpenFicha(lead.id)}>Ficha 360</button>{confirmed ? <button className="button ghost" onClick={() => setEditingClient(lead)}>Datos</button> : <button className="button dark" onClick={() => onEditDraft(lead.id)}>Continuar proceso</button>}</div></td></tr>;
    })}</tbody></table>{!rows.length && <div className="empty-state">No hay coincidencias.</div>}</div>
    {editingClient && <ClientIntakeEditor lead={editingClient} onClose={() => setEditingClient(null)} onSaved={onUpdated}/>} 
  </div>;
}

export function ReservationPipeline({ leads, onUpdated }: { leads: Lead[]; onUpdated: () => Promise<void> }) {
  const [busy, setBusy] = useState('');
  async function change(leadId: string, status: string) {
    setBusy(leadId);
    try { await updateLeadStatus(leadId, status); await onUpdated(); }
    finally { setBusy(''); }
  }
  return <div className="screen-stack"><section className="page-heading"><div><p className="eyebrow">CONVERSIÓN</p><h1>Pipeline comercial</h1><p className="muted">El pipeline acompaña el proceso. “Confirmado” no se selecciona manualmente: aparece únicamente después de Completar reserva.</p></div></section><div className="kanban-board">{stageColumns.map(stage => <section className="kanban-column" key={stage}><header><strong>{stage}</strong><span>{leads.filter(lead => (lead.estado || 'nuevo').toLowerCase() === stage).length}</span></header><div>{leads.filter(lead => (lead.estado || 'nuevo').toLowerCase() === stage).map(lead => <article className="kanban-card" key={lead.id}><div className="kanban-code">{lead.codigo}</div><strong>{lead.reservation_reference || lead.servicio || 'Ingreso sin referencia'}</strong><p>{lead.hotel_partners?.name || lead.canal || 'Sin origen'} · {lead.prioridad || 'Sin fecha'}</p><small>{stage === 'confirmado' ? '06 · En Operaciones' : flowLabel(lead.sales_stage)}</small>{stage === 'confirmado' ? <span className="ready-chip">En Operaciones</span> : <select disabled={busy === lead.id} value={(lead.estado || 'nuevo').toLowerCase()} onChange={event => void change(lead.id, event.target.value)}>{stageOptions.map(option => <option key={option}>{option}</option>)}</select>}</article>)}</div></section>)}</div></div>;
}
