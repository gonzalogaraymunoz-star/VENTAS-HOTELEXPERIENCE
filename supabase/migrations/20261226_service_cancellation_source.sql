-- LINK Ventas · Ficha 360: cancelar un servicio con su fuente, sin borrar el rastro.
-- Aditivo y reversible: agrega tres columnas anulables a lead_services.
-- No modifica ni borra datos existentes. booking_status ya admite 'cancelled'.
--
-- Reversión:
--   alter table public.lead_services drop column if exists cancelled_at;
--   alter table public.lead_services drop column if exists cancellation_source;
--   alter table public.lead_services drop column if exists reactivated_at;

alter table public.lead_services
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancellation_source text,
  add column if not exists reactivated_at timestamptz;

comment on column public.lead_services.cancelled_at is
  'Momento en que el servicio se marcó cancelado desde la ficha 360 de LINK Ventas.';
comment on column public.lead_services.cancellation_source is
  'Fuente que ordena la cancelación del servicio (mensaje, correo o enlace). Sin fuente no se cancela.';
comment on column public.lead_services.reactivated_at is
  'Momento en que el servicio se reactivó. cancelled_at y cancellation_source quedan como historial.';
