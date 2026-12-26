import { supabase } from './supabase';
import type { LeadService } from '../types';

// Cancelar un servicio es una accion explicita sobre un servicio concreto.
// Nunca borra la fila: cambia su estado, guarda cuando ocurrio y la fuente que lo ordena.

const STATUS_LABELS: Record<string, string> = {
  quoted: 'Cotizado',
  hold: 'En espera',
  confirmed: 'Confirmado',
  completed: 'Completado',
  cancelled: 'Cancelado',
  expired: 'Vencido',
};

export function serviceStatusLabel(status?: string | null) {
  const key = String(status || '').trim();
  if (!key) return 'Estado pendiente';
  return STATUS_LABELS[key] || key;
}

export function isServiceCancelled(service: Pick<LeadService, 'booking_status'>) {
  return String(service.booking_status || '') === 'cancelled';
}

export function cancellationStampLabel(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('es-CL', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Santiago' }).format(date);
}

export async function cancelServices(input: { serviceIds: string[]; source: string }): Promise<{ cancelled: number; cancelledAt: string }> {
  const source = String(input.source || '').trim();
  if (!source) throw new Error('La fuente de la cancelación es obligatoria: sin fuente no se cancela.');
  const ids = Array.from(new Set(input.serviceIds.map(id => String(id || '')).filter(Boolean)));
  if (!ids.length) throw new Error('No hay servicios para cancelar.');
  const cancelledAt = new Date().toISOString();
  const { data, error } = await supabase
    .from('lead_services')
    .update({ booking_status: 'cancelled', cancelled_at: cancelledAt, cancellation_source: source })
    .in('id', ids)
    .select('id');
  if (error) throw error;
  const cancelled = (data || []).length;
  if (cancelled !== ids.length) {
    throw new Error(`Se cancelaron ${cancelled} de ${ids.length} servicios. Revisa la ficha antes de repetir la acción.`);
  }
  return { cancelled, cancelledAt };
}

export async function reactivateService(input: { serviceId: string; leadIsConfirmed: boolean }): Promise<{ status: string; reactivatedAt: string }> {
  const status = input.leadIsConfirmed ? 'confirmed' : 'quoted';
  const reactivatedAt = new Date().toISOString();
  // Reactivar no borra el rastro: cancelled_at y cancellation_source quedan como historial.
  const { error } = await supabase
    .from('lead_services')
    .update({ booking_status: status, reactivated_at: reactivatedAt })
    .eq('id', input.serviceId);
  if (error) throw error;
  return { status, reactivatedAt };
}
