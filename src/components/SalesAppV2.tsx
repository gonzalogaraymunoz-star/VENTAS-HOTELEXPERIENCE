import { lazy, Suspense, useEffect, useState } from 'react';
import { Banknote, BookOpen, Boxes, ExternalLink, LayoutDashboard, LogOut, Menu, Plus, RefreshCw, Route, ShoppingBag, Users, X, Kanban, Store, ShieldCheck } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { loadLeads, loadPayments, loadReferenceData, loadServices } from '../lib/sales';
import type { HotelPartner, Lead, LeadService, PaymentMovement, Product, Profile, SellerProfile, SellableTourDeparture, Supplier } from '../types';
import EmbeddedCatalog from './EmbeddedCatalog';
import SalesFlowForm from './SalesFlowForm';
import { ProductWorkspace } from './SalesWorkspaces';
import { AccountWorkspace } from './ClientPaymentsWorkspace';
import { ReservationClientsWorkspace, ReservationDashboard, ReservationPipeline } from './ReservationWorkspaces';
import TourSalesBoard from './TourSalesBoard';
import ClientFicha360 from './ClientFicha360';
const PartnerAccountsAdmin = lazy(() => import('./PartnerAccountsAdmin'));

type Screen = 'ficha360' | 'dashboard' | 'new-sale' | 'tours' | 'leads' | 'pipeline' | 'catalog' | 'products' | 'payments' | 'seller-desk' | 'access-admin' | 'preview-desk';

type PendingResolution={taskKey:string;title:string;detail:string;step:number;destination:string};

type AppData = {
  hotels: HotelPartner[];
  products: Product[];
  suppliers: Supplier[];
  sellers: SellerProfile[];
  leads: Lead[];
  services: LeadService[];
  payments: PaymentMovement[];
};

const emptyData: AppData = { hotels: [], products: [], suppliers: [], sellers: [], leads: [], services: [], payments: [] };

export default function SalesAppV2({ profile }: { profile: Profile }) {
  const [screen, setScreen] = useState<Screen>(window.location.hash.startsWith('#ficha360/') ? 'ficha360' : 'dashboard');
  const [fichaLeadId, setFichaLeadId] = useState(() => decodeURIComponent(window.location.hash.slice('#ficha360/'.length)));
  useEffect(() => {
    function routeFicha() {
      if (!window.location.hash.startsWith('#ficha360/')) return;
      setFichaLeadId(decodeURIComponent(window.location.hash.slice('#ficha360/'.length)));
      setScreen('ficha360');
    }
    window.addEventListener('hashchange', routeFicha);
    return () => window.removeEventListener('hashchange', routeFicha);
  }, []);
  function openFicha(leadId = 'new') { window.location.hash = `ficha360/${encodeURIComponent(leadId)}`; setFichaLeadId(leadId); setScreen('ficha360'); }
  const [data, setData] = useState<AppData>(emptyData);
  const [loading, setLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const [error, setError] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [editLeadId, setEditLeadId] = useState('');
  const [initialProductId, setInitialProductId] = useState('');
  const [initialDeparture,setInitialDeparture]=useState<SellableTourDeparture|null>(null);
  const [paymentLeadId, setPaymentLeadId] = useState('');
  const [pendingResolution,setPendingResolution]=useState<PendingResolution|null>(null);

  async function refresh() {
    setLoading(true); setError('');
    try {
      const [reference, leads, services, payments] = await Promise.all([
        loadReferenceData(), loadLeads(), loadServices(), loadPayments(),
      ]);
      const activeLeads = leads.filter(lead => String(lead.lifecycle_stage || 'commercial') !== 'historical');
      const activeLeadIds = new Set(activeLeads.map(lead => lead.id));
      const activeServices = services.filter(service => activeLeadIds.has(service.lead_id));
      const activeServiceIds = new Set(activeServices.map(service => service.id));
      const activePayments = payments.filter(payment => Boolean(payment.lead_service_id && activeServiceIds.has(payment.lead_service_id)));
      setData({ ...reference, leads: activeLeads, services: activeServices, payments: activePayments });
    } catch (e: any) {
      setError(e?.message || 'No fue posible cargar los datos.');
    } finally { setLoading(false); setInitialized(true); }
  }

  useEffect(() => { void refresh(); }, []);

  useEffect(() => {
    const openPending = (event: Event) => {
      const detail = (event as CustomEvent<{leadId?:string;taskKey?:string;title?:string;detail?:string;step?:number;destination?:string}>).detail;
      if (!detail?.leadId) return;
      setEditLeadId(detail.leadId);
      setInitialProductId('');
      setInitialDeparture(null);
      setPendingResolution({
        taskKey:detail.taskKey||'',
        title:detail.title||'Pendiente comercial',
        detail:detail.detail||'Completa esta acción para continuar el proceso.',
        step:Number.isFinite(detail.step)?Number(detail.step):0,
        destination:detail.destination||'Cotización e ingreso'
      });
      setScreen('new-sale');
      setMobileOpen(false);
    };
    window.addEventListener('link:open-pending-task', openPending as EventListener);
    return () => window.removeEventListener('link:open-pending-task', openPending as EventListener);
  }, []);

  const nav: { id: Screen; label: string; icon: any }[] = [
    { id: 'dashboard', label: 'Inicio', icon: LayoutDashboard },
    { id: 'new-sale', label: 'Cotización e ingreso', icon: ShoppingBag },
    { id: 'tours', label: 'Tours / Operaciones', icon: Route },
    { id: 'catalog', label: 'Catálogo', icon: BookOpen },
    { id: 'seller-desk', label: 'Escritorio vendedor', icon: Store },
    ...(profile.role === 'admin' ? [{ id: 'access-admin' as Screen, label: 'Accesos', icon: ShieldCheck }, { id: 'preview-desk' as Screen, label: 'Probar escritorio seguro', icon: ShieldCheck }] : []),
    { id: 'leads', label: 'Clientes', icon: Users },
    { id: 'pipeline', label: 'Pipeline', icon: Kanban },
    { id: 'products', label: 'Productos', icon: Boxes },
    { id: 'payments', label: 'Cobros', icon: Banknote },
  ];

  async function openSafePreview(){
    const previewOrigin='https://feature-seller-desk-tv12-pag.link-ventas-hotel.pages.dev';
    let previewWindow:Window|null=null;
    const onReady=(event:MessageEvent)=>{
      if(event.origin!==previewOrigin||event.source!==previewWindow||event.data?.type!=='LINK_VENTAS_PREVIEW_READY')return;
      void supabase.auth.getSession().then(({data})=>{
        if(!data.session){previewWindow?.close();setError('No se encontró una sesión activa de LINK Ventas.');return;}
        previewWindow?.postMessage({type:'LINK_VENTAS_PREVIEW_SESSION',access_token:data.session.access_token},previewOrigin);
        window.removeEventListener('message',onReady);
      });
    };
    window.addEventListener('message',onReady);
    previewWindow=window.open(previewOrigin+'/#/escritorio','_blank');
    if(!previewWindow){window.removeEventListener('message',onReady);setError('El navegador bloqueó la ventana de prueba. Permite ventanas emergentes para LINK Ventas.');}
  }

  function go(next: Screen) { setScreen(next); setMobileOpen(false); }
  function newIntake(productId = '',departure:SellableTourDeparture|null=null) { setPendingResolution(null);setEditLeadId(''); setInitialProductId(productId);setInitialDeparture(departure); go('new-sale'); }
  function editIntake(leadId: string) { setPendingResolution(null);setEditLeadId(leadId); setInitialProductId('');setInitialDeparture(null); go('new-sale'); }
  function openPayments(leadId = '') { setPaymentLeadId(leadId); go('payments'); }
  const operationsUrl = import.meta.env.VITE_OPERATIONS_URL as string | undefined;
  const confirmedServices = data.services.filter(service => ['confirmed', 'completed'].includes(String(service.booking_status)));
  const salesFormKey = editLeadId ? `lead:${editLeadId}:${pendingResolution?.taskKey||'normal'}` : initialDeparture?`departure:${initialDeparture.departure_id}`:initialProductId ? `product:${initialProductId}` : 'new-sale';

  return <div className="app-shell">
    <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}>
      <div className="sidebar-head"><div className="brand-mark inverse">LINK</div><button className="icon-button sidebar-close" onClick={() => setMobileOpen(false)}><X size={19}/></button></div>
      <div className="product-name"><strong>Ventas</strong><span>HOTEL EXPERIENCE</span></div>
      <nav>{nav.map(item => <button key={item.id} className={`nav-item ${screen === item.id ? 'active' : ''}`} onClick={() => { if(item.id==='new-sale') newIntake(); else if(item.id==='seller-desk'){ window.location.hash='#/escritorio'; setMobileOpen(false); } else if(item.id==='preview-desk'){ setMobileOpen(false); void openSafePreview(); } else go(item.id); }}><item.icon size={18}/><span>{item.label}</span></button>)}</nav>
      <div className="sidebar-spacer"/>
      {operationsUrl && <a className="nav-item" href={operationsUrl} target="_blank" rel="noreferrer"><ExternalLink size={18}/><span>Ir a Operaciones</span></a>}
      <button className="nav-item" onClick={() => supabase.auth.signOut()}><LogOut size={18}/><span>Cerrar sesión</span></button>
      <div className="profile-mini"><div className="avatar">{(profile.full_name || profile.email || 'U').slice(0, 1).toUpperCase()}</div><div><strong>{profile.full_name || 'Usuario'}</strong><span>{profile.role}</span></div></div>
    </aside>

    {mobileOpen && <button className="backdrop" onClick={() => setMobileOpen(false)} aria-label="Cerrar menú"/>}

    <main className="workspace">
      <header className="topbar">
        <button className="icon-button mobile-menu" onClick={() => setMobileOpen(true)}><Menu size={20}/></button>
        <div><p className="eyebrow">LINK VENTAS</p><strong>{titleFor(screen)}</strong></div>
        <div className="top-actions"><button className="button ghost" onClick={() => void refresh()}><RefreshCw size={16} className={loading ? 'spin' : ''}/><span>Actualizar</span></button><button className="button dark" onClick={() => newIntake()}><Plus size={16}/> Nueva cotización</button></div>
      </header>

      <section className="content-area">
        {error && <div className="error-box page-error">{error}</div>}
        {loading && !initialized ? <div className="loading-panel">Cargando información comercial…</div> : <>
          {screen === 'ficha360' && <ClientFicha360 key={fichaLeadId} leadId={fichaLeadId === 'new' ? undefined : fichaLeadId} hotels={data.hotels} sellers={profile.role === 'agent' ? data.sellers.filter(seller => seller.id === profile.id) : data.sellers} canEdit={profile.is_active && ['admin','manager','agent'].includes(profile.role)} onClose={() => { window.history.replaceState(null, '', window.location.pathname + window.location.search); go('leads'); }} onSaved={refresh}/>}
          {screen === 'dashboard' && <ReservationDashboard leads={data.leads} services={data.services} payments={data.payments} onNew={() => newIntake()} onEdit={editIntake} onClients={() => go('leads')} onPayments={() => openPayments()} onPipeline={() => go('pipeline')}/>} 
          {screen === 'new-sale' && <SalesFlowForm key={salesFormKey} profile={profile} hotels={data.hotels} products={data.products} suppliers={data.suppliers} sellers={data.sellers} leads={data.leads} services={data.services} initialLeadId={editLeadId} initialProductId={initialProductId} initialDeparture={initialDeparture||undefined} pendingContext={pendingResolution||undefined} operationsUrl={operationsUrl} onSaved={refresh} onCompleted={async () => { await refresh(); setPendingResolution(null);setEditLeadId(''); setInitialProductId('');setInitialDeparture(null); go('leads'); }}/>} 
          {screen === 'tours'&&<TourSalesBoard onAddReservation={departure=>newIntake(departure.product_catalog_id||'',departure)}/>} 
          {screen === 'catalog' && <EmbeddedCatalog/>} 
          {screen === 'leads' && <ReservationClientsWorkspace leads={data.leads} services={data.services} hotels={data.hotels} sellers={data.sellers} onEditDraft={editIntake} onOpenFicha={openFicha} onUpdated={refresh}/>} 
          {screen === 'pipeline' && <ReservationPipeline leads={data.leads} onUpdated={refresh}/>} 
          {screen === 'products' && <ProductWorkspace products={data.products} onQuote={productId => newIntake(productId)}/>} 
          {screen === 'access-admin' && profile.role === 'admin' && <Suspense fallback={<div className="loading-panel">Cargando permisos…</div>}><PartnerAccountsAdmin/></Suspense>}
          {screen === 'payments' && <AccountWorkspace leads={data.leads} payments={data.payments} services={confirmedServices} initialLeadId={paymentLeadId} operationsUrl={operationsUrl} onAdded={refresh}/>} 
        </>}
      </section>
    </main>
  </div>;
}

function titleFor(screen: Screen) {
  return ({
    'ficha360': 'Ficha 360 privada',
    dashboard: 'Centro de trabajo',
    'new-sale': 'Cotización e ingreso',
    tours:'Tours asignados · Operaciones',
    catalog: 'Catálogo visual',
    leads: 'Clientes y reservas',
    pipeline: 'Pipeline comercial',
    products: 'Productos y tarifas',
    payments: 'Cobros y documentos',
    'seller-desk': 'Escritorio vendedor',
    'access-admin': 'Administración de accesos',
    'preview-desk': 'Prueba segura del escritorio',
  } as Record<Screen, string>)[screen];
}
