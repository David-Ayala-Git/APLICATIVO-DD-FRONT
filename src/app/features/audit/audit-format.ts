import { cop } from '../../shared/format';
import { Label } from '../../shared/labels';

export interface AuditModuleOption {
  value: string;
  label: string;
  shortLabel: string;
  badge: Label['badge'];
  icon: string;
  tone: 'violet' | 'green' | 'cyan' | 'orange' | 'red' | 'gray';
}

export const AUDIT_MODULES: AuditModuleOption[] = [
  {
    value: 'crm',
    label: 'CRM y Planes',
    shortLabel: 'CRM',
    badge: 'badge-violet',
    icon: 'fas fa-users',
    tone: 'violet',
  },
  {
    value: 'billing',
    label: 'Facturacion y Pagos',
    shortLabel: 'Finanzas',
    badge: 'badge-success',
    icon: 'fas fa-file-invoice-dollar',
    tone: 'green',
  },
  {
    value: 'network',
    label: 'Red y Dispositivos',
    shortLabel: 'Red',
    badge: 'badge-info',
    icon: 'fas fa-network-wired',
    tone: 'cyan',
  },
  {
    value: 'support',
    label: 'Soporte y Tecnicos',
    shortLabel: 'Soporte',
    badge: 'badge-warning',
    icon: 'fas fa-headset',
    tone: 'orange',
  },
  {
    value: 'comms',
    label: 'Comunicaciones e IA',
    shortLabel: 'Comms',
    badge: 'badge-info',
    icon: 'fab fa-whatsapp',
    tone: 'cyan',
  },
  {
    value: 'auth',
    label: 'Usuarios y Config.',
    shortLabel: 'Usuarios',
    badge: 'badge-violet',
    icon: 'fas fa-user-shield',
    tone: 'violet',
  },
  {
    value: 'reports',
    label: 'Reportes',
    shortLabel: 'Reportes',
    badge: 'badge-gray',
    icon: 'fas fa-chart-line',
    tone: 'gray',
  },
];

const MODULE_MAP: Record<string, AuditModuleOption> = Object.fromEntries(
  AUDIT_MODULES.map((m) => [m.value, m]),
);

export function auditModuleMeta(moduleKey: string | null | undefined): AuditModuleOption {
  if (!moduleKey) {
    return {
      value: 'other',
      label: 'Sistema',
      shortLabel: 'Sistema',
      badge: 'badge-gray',
      icon: 'fas fa-circle-dot',
      tone: 'gray',
    };
  }
  return (
    MODULE_MAP[moduleKey.toLowerCase()] ?? {
      value: moduleKey,
      label: moduleKey,
      shortLabel: moduleKey,
      badge: 'badge-gray',
      icon: 'fas fa-circle-dot',
      tone: 'gray',
    }
  );
}

export interface AuditActionMeta extends Label {
  icon: string;
}

const ACTION_LABELS: Record<string, AuditActionMeta> = {
  // Auth / Config
  'tenant.create': { text: 'Creacion de proveedor', badge: 'badge-violet', icon: 'fas fa-building' },
  'tenant.module_toggle': { text: 'Cambio de modulo', badge: 'badge-info', icon: 'fas fa-cubes' },
  'tenant.branding': { text: 'Cambio de marca', badge: 'badge-info', icon: 'fas fa-palette' },
  'user.create': { text: 'Creacion de usuario', badge: 'badge-success', icon: 'fas fa-user-plus' },
  'role.create': { text: 'Creacion de rol', badge: 'badge-success', icon: 'fas fa-shield-halved' },
  'role.update': { text: 'Edicion de rol', badge: 'badge-info', icon: 'fas fa-pen-to-square' },
  'role.status': { text: 'Estado de rol', badge: 'badge-warning', icon: 'fas fa-toggle-on' },
  'role.delete': { text: 'Eliminacion de rol', badge: 'badge-danger', icon: 'fas fa-trash' },
  // CRM
  'client.create': { text: 'Creacion de cliente', badge: 'badge-success', icon: 'fas fa-user-plus' },
  'client.update': { text: 'Edicion de cliente', badge: 'badge-info', icon: 'fas fa-user-pen' },
  'client.status': { text: 'Estado de cliente', badge: 'badge-warning', icon: 'fas fa-user-clock' },
  'client.delete': { text: 'Eliminacion de cliente', badge: 'badge-danger', icon: 'fas fa-user-minus' },
  'contract.create': { text: 'Creacion de contrato', badge: 'badge-success', icon: 'fas fa-file-signature' },
  'contract.sign': { text: 'Firma de contrato', badge: 'badge-success', icon: 'fas fa-signature' },
  'plan.create': { text: 'Creacion de plan', badge: 'badge-success', icon: 'fas fa-layer-group' },
  'plan.update': { text: 'Edicion de plan', badge: 'badge-info', icon: 'fas fa-pen' },
  'plan.status': { text: 'Estado de plan', badge: 'badge-warning', icon: 'fas fa-toggle-on' },
  'plan.delete': { text: 'Eliminacion de plan', badge: 'badge-danger', icon: 'fas fa-trash' },
  // Billing
  'invoice.create': { text: 'Emision de factura', badge: 'badge-success', icon: 'fas fa-file-invoice-dollar' },
  'invoice.update': { text: 'Edicion de factura', badge: 'badge-info', icon: 'fas fa-pen' },
  'invoice.delete': { text: 'Eliminacion de factura', badge: 'badge-danger', icon: 'fas fa-trash' },
  'billing.run': { text: 'Facturacion masiva', badge: 'badge-violet', icon: 'fas fa-bolt' },
  'billing.overdue_refresh': { text: 'Actualizacion de vencidas', badge: 'badge-warning', icon: 'fas fa-clock' },
  'payment.manual': { text: 'Registro de pago manual', badge: 'badge-success', icon: 'fas fa-money-bill-wave' },
  'payment.update': { text: 'Edicion de pago', badge: 'badge-info', icon: 'fas fa-pen' },
  'payment.delete': { text: 'Eliminacion de pago', badge: 'badge-danger', icon: 'fas fa-trash' },
  // Network
  'router.create': { text: 'Registro de router', badge: 'badge-success', icon: 'fas fa-server' },
  'router.cut': { text: 'Corte de servicio', badge: 'badge-danger', icon: 'fas fa-power-off' },
  'router.enable': { text: 'Reactivacion de servicio', badge: 'badge-success', icon: 'fas fa-plug-circle-check' },
  'router.queue': { text: 'Ajuste de cola MikroTik', badge: 'badge-info', icon: 'fas fa-gauge-high' },
  'onu.register': { text: 'Registro de ONU', badge: 'badge-success', icon: 'fas fa-satellite-dish' },
  'onu.authorize': { text: 'Autorizacion de ONU', badge: 'badge-success', icon: 'fas fa-circle-check' },
  'onu.signal': { text: 'Senal optica ONU', badge: 'badge-info', icon: 'fas fa-signal' },
  'node.create': { text: 'Creacion de nodo / NAP', badge: 'badge-success', icon: 'fas fa-map-pin' },
  'node.update': { text: 'Edicion de nodo / NAP', badge: 'badge-info', icon: 'fas fa-pen' },
  'node.delete': { text: 'Eliminacion de nodo / NAP', badge: 'badge-danger', icon: 'fas fa-trash' },
  'nap.assign': { text: 'Asignacion puerto NAP', badge: 'badge-info', icon: 'fas fa-plug' },
  'nap.unassign': { text: 'Liberacion puerto NAP', badge: 'badge-warning', icon: 'fas fa-link-slash' },
  'fiber_link.create': { text: 'Creacion trazado fibra', badge: 'badge-success', icon: 'fas fa-route' },
  'fiber_link.update': { text: 'Edicion trazado fibra', badge: 'badge-info', icon: 'fas fa-pen' },
  'fiber_link.delete': { text: 'Eliminacion trazado fibra', badge: 'badge-danger', icon: 'fas fa-trash' },
  'equipment.create': { text: 'Registro de dispositivo', badge: 'badge-success', icon: 'fas fa-box-open' },
  'equipment.update': { text: 'Edicion de dispositivo', badge: 'badge-info', icon: 'fas fa-pen' },
  'equipment.delete': { text: 'Eliminacion de dispositivo', badge: 'badge-danger', icon: 'fas fa-trash' },
  'equipment.assign': { text: 'Asignacion de dispositivo', badge: 'badge-info', icon: 'fas fa-dolly' },
  // Support
  'ticket.create': { text: 'Creacion de ticket', badge: 'badge-success', icon: 'fas fa-ticket' },
  'ticket.assign': { text: 'Asignacion de ticket', badge: 'badge-info', icon: 'fas fa-user-tag' },
  'ticket.start': { text: 'Inicio de ticket', badge: 'badge-info', icon: 'fas fa-play' },
  'ticket.finish': { text: 'Finalizacion de ticket', badge: 'badge-success', icon: 'fas fa-flag-checkered' },
  'ticket.resolve': { text: 'Resolucion de ticket', badge: 'badge-success', icon: 'fas fa-circle-check' },
  'ticket.close': { text: 'Cierre de ticket', badge: 'badge-gray', icon: 'fas fa-lock' },
  'technician.create': { text: 'Registro de tecnico', badge: 'badge-success', icon: 'fas fa-user-gear' },
  'technician.status': { text: 'Estado de tecnico', badge: 'badge-warning', icon: 'fas fa-toggle-on' },
  'work_order.create': { text: 'Creacion orden de trabajo', badge: 'badge-success', icon: 'fas fa-clipboard-list' },
  'work_order.update': { text: 'Edicion orden de trabajo', badge: 'badge-info', icon: 'fas fa-pen' },
  'work_order.delete': { text: 'Eliminacion orden de trabajo', badge: 'badge-danger', icon: 'fas fa-trash' },
  'work_order.start': { text: 'Inicio orden de trabajo', badge: 'badge-info', icon: 'fas fa-play' },
  'work_order.finish': { text: 'Cierre orden de trabajo', badge: 'badge-success', icon: 'fas fa-check-double' },
  // Comms & Reports
  'whatsapp.send': { text: 'Envio WhatsApp', badge: 'badge-info', icon: 'fab fa-whatsapp' },
  'ai_agent.create': { text: 'Creacion agente IA', badge: 'badge-violet', icon: 'fas fa-robot' },
  'report.refresh': { text: 'Actualizacion reporte', badge: 'badge-info', icon: 'fas fa-chart-line' },
};

export function auditActionLabel(action: string | null | undefined): AuditActionMeta {
  if (!action) {
    return { text: 'Accion', badge: 'badge-gray', icon: 'fas fa-circle-dot' };
  }
  if (ACTION_LABELS[action]) {
    return ACTION_LABELS[action];
  }
  if (action.endsWith('.delete')) {
    return { text: action, badge: 'badge-danger', icon: 'fas fa-trash' };
  }
  if (action.endsWith('.create') || action.endsWith('.register')) {
    return { text: action, badge: 'badge-success', icon: 'fas fa-plus' };
  }
  return { text: action, badge: 'badge-info', icon: 'fas fa-bolt' };
}

export interface ParsedAuditField {
  key: string;
  label: string;
  value: string;
  isUuid?: boolean;
}

const FIELD_LABELS: Record<string, string> = {
  clientCode: 'Codigo',
  fullName: 'Nombre',
  name: 'Nombre',
  email: 'Correo',
  document: 'Documento',
  phone: 'Telefono',
  address: 'Direccion',
  role: 'Rol',
  status: 'Estado',
  amount: 'Monto',
  method: 'Metodo',
  externalReference: 'Referencia',
  period: 'Periodo',
  dueDate: 'Vencimiento',
  slug: 'Slug',
  enabled: 'Habilitado',
  serial: 'Serial',
  serialNumber: 'Serial',
  macAddress: 'MAC',
  model: 'Modelo',
  type: 'Tipo',
  vendor: 'Fabricante',
  host: 'Host / IP',
  ipAddress: 'IP',
  pppoeUser: 'Usuario PPPoE',
  secretId: 'Secreto',
  subject: 'Asunto',
  priority: 'Prioridad',
  portNumber: 'Puerto',
  price: 'Precio',
  technology: 'Tecnologia',
  downloadMbps: 'Bajada',
  uploadMbps: 'Subida',
  brandPrimary: 'Color primario',
  brandAccent: 'Color acento',
  templateName: 'Plantilla',
  rxPowerDbm: 'Potencia RX',
};

const HIDDEN_IN_PREVIEW = new Set(['password', 'apiPassword', 'passwordHash', 'secret', 'token']);
const CURRENCY_FIELDS = new Set(['amount', 'price']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatFieldValue(key: string, raw: string): string {
  if (raw === 'true') {
    return 'Si';
  }
  if (raw === 'false') {
    return 'No';
  }
  if (CURRENCY_FIELDS.has(key)) {
    const num = Number(raw);
    if (!Number.isNaN(num)) {
      return cop(num);
    }
  }
  if (key === 'downloadMbps' || key === 'uploadMbps') {
    return `${raw} Mbps`;
  }
  if (key === 'rxPowerDbm') {
    return `${raw} dBm`;
  }
  return raw;
}

/**
 * Extrae pares clave=valor legibles desde el toString() de los DTOs Java
 * guardados en audit_log.detail (p. ej. "[CreateClientRequest[fullName=Ana, ...]]").
 */
export function parseAuditDetail(detail: string | null | undefined): ParsedAuditField[] {
  if (!detail || !detail.trim()) {
    return [];
  }

  const fields: ParsedAuditField[] = [];
  const regex = /([a-zA-Z][a-zA-Z0-9_]*)=([^,\[\]]+)/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(detail)) !== null) {
    const key = match[1];
    const rawValue = match[2].trim();
    if (!rawValue || rawValue === 'null' || HIDDEN_IN_PREVIEW.has(key)) {
      continue;
    }
    const isUuid = UUID_RE.test(rawValue);
    fields.push({
      key,
      label: FIELD_LABELS[key] ?? key,
      value: formatFieldValue(key, rawValue),
      isUuid,
    });
  }

  return fields;
}

/** Prioriza campos legibles (no UUID) para la vista rapida en tabla o linea de tiempo. */
export function previewAuditFields(detail: string | null | undefined, max = 3): ParsedAuditField[] {
  const all = parseAuditDetail(detail);
  const human = all.filter((f) => !f.isUuid);
  const source = human.length > 0 ? human : all;
  return source.slice(0, max);
}

/** Tiempo relativo corto en espanol ("Hace 3 min", "Hace 2 h", "Ayer"). */
export function relativeAuditTime(isoDate: string | null | undefined, nowMs = Date.now()): string {
  if (!isoDate) {
    return '—';
  }
  const time = new Date(isoDate).getTime();
  if (Number.isNaN(time)) {
    return '—';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - time) / 1000));
  if (diffSec < 60) {
    return 'Hace un momento';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `Hace ${diffMin} min`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `Hace ${diffHours} h`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) {
    return 'Ayer';
  }
  if (diffDays < 30) {
    return `Hace ${diffDays} dias`;
  }
  return new Date(time).toLocaleDateString('es-CO', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/** Etiqueta de agrupacion por dia para la vista de linea de tiempo. */
export function auditDayGroupLabel(isoDate: string, now = new Date()): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) {
    return 'Sin fecha';
  }
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  if (sameDay(d, now)) {
    return 'Hoy';
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) {
    return 'Ayer';
  }
  return d.toLocaleDateString('es-CO', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
}
