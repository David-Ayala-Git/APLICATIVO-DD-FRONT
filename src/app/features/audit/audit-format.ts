import { Label } from '../../shared/labels';

export interface AuditModuleOption {
  value: string;
  label: string;
  badge: Label['badge'];
  icon: string;
}

export const AUDIT_MODULES: AuditModuleOption[] = [
  { value: 'crm', label: 'CRM y Planes', badge: 'badge-violet', icon: 'fas fa-users' },
  { value: 'billing', label: 'Facturacion y Pagos', badge: 'badge-success', icon: 'fas fa-file-invoice-dollar' },
  { value: 'network', label: 'Red y Dispositivos', badge: 'badge-info', icon: 'fas fa-network-wired' },
  { value: 'support', label: 'Soporte y Tecnicos', badge: 'badge-warning', icon: 'fas fa-headset' },
  { value: 'comms', label: 'Comunicaciones e IA', badge: 'badge-info', icon: 'fab fa-whatsapp' },
  { value: 'auth', label: 'Usuarios y Config.', badge: 'badge-violet', icon: 'fas fa-user-shield' },
  { value: 'reports', label: 'Reportes', badge: 'badge-gray', icon: 'fas fa-chart-line' },
];

const MODULE_MAP: Record<string, AuditModuleOption> = Object.fromEntries(
  AUDIT_MODULES.map((m) => [m.value, m]),
);

export function auditModuleMeta(moduleKey: string | null | undefined): AuditModuleOption {
  if (!moduleKey) {
    return { value: 'other', label: 'Sistema', badge: 'badge-gray', icon: 'fas fa-circle-dot' };
  }
  return (
    MODULE_MAP[moduleKey.toLowerCase()] ?? {
      value: moduleKey,
      label: moduleKey,
      badge: 'badge-gray',
      icon: 'fas fa-circle-dot',
    }
  );
}

const ACTION_LABELS: Record<string, Label> = {
  // Auth / Config
  'tenant.create': { text: 'Creacion de proveedor', badge: 'badge-violet' },
  'tenant.module_toggle': { text: 'Cambio de modulo', badge: 'badge-info' },
  'tenant.branding': { text: 'Cambio de marca', badge: 'badge-info' },
  'user.create': { text: 'Creacion de usuario', badge: 'badge-success' },
  'role.create': { text: 'Creacion de rol', badge: 'badge-success' },
  'role.update': { text: 'Edicion de rol', badge: 'badge-info' },
  'role.status': { text: 'Estado de rol', badge: 'badge-warning' },
  'role.delete': { text: 'Eliminacion de rol', badge: 'badge-danger' },
  // CRM
  'client.create': { text: 'Creacion de cliente', badge: 'badge-success' },
  'client.update': { text: 'Edicion de cliente', badge: 'badge-info' },
  'client.status': { text: 'Estado de cliente', badge: 'badge-warning' },
  'contract.create': { text: 'Creacion de contrato', badge: 'badge-success' },
  'contract.sign': { text: 'Firma de contrato', badge: 'badge-success' },
  'plan.create': { text: 'Creacion de plan', badge: 'badge-success' },
  'plan.update': { text: 'Edicion de plan', badge: 'badge-info' },
  'plan.status': { text: 'Estado de plan', badge: 'badge-warning' },
  'plan.delete': { text: 'Eliminacion de plan', badge: 'badge-danger' },
  // Billing
  'invoice.create': { text: 'Emision de factura', badge: 'badge-success' },
  'invoice.update': { text: 'Edicion de factura', badge: 'badge-info' },
  'invoice.delete': { text: 'Eliminacion de factura', badge: 'badge-danger' },
  'billing.run': { text: 'Facturacion masiva', badge: 'badge-violet' },
  'billing.overdue_refresh': { text: 'Actualizacion de vencidas', badge: 'badge-warning' },
  'payment.manual': { text: 'Registro de pago manual', badge: 'badge-success' },
  'payment.update': { text: 'Edicion de pago', badge: 'badge-info' },
  'payment.delete': { text: 'Eliminacion de pago', badge: 'badge-danger' },
  // Network
  'router.create': { text: 'Registro de router', badge: 'badge-success' },
  'router.cut': { text: 'Corte de servicio', badge: 'badge-danger' },
  'router.enable': { text: 'Reactivacion de servicio', badge: 'badge-success' },
  'router.queue': { text: 'Ajuste de cola MikroTik', badge: 'badge-info' },
  'onu.register': { text: 'Registro de ONU', badge: 'badge-success' },
  'onu.authorize': { text: 'Autorizacion de ONU', badge: 'badge-success' },
  'onu.signal': { text: 'Senal optica ONU', badge: 'badge-info' },
  'node.create': { text: 'Creacion de nodo / NAP', badge: 'badge-success' },
  'node.update': { text: 'Edicion de nodo / NAP', badge: 'badge-info' },
  'node.delete': { text: 'Eliminacion de nodo / NAP', badge: 'badge-danger' },
  'nap.assign': { text: 'Asignacion puerto NAP', badge: 'badge-info' },
  'nap.unassign': { text: 'Liberacion puerto NAP', badge: 'badge-warning' },
  'fiber_link.create': { text: 'Creacion trazado fibra', badge: 'badge-success' },
  'fiber_link.update': { text: 'Edicion trazado fibra', badge: 'badge-info' },
  'fiber_link.delete': { text: 'Eliminacion trazado fibra', badge: 'badge-danger' },
  'equipment.create': { text: 'Registro de dispositivo', badge: 'badge-success' },
  'equipment.update': { text: 'Edicion de dispositivo', badge: 'badge-info' },
  'equipment.delete': { text: 'Eliminacion de dispositivo', badge: 'badge-danger' },
  'equipment.assign': { text: 'Asignacion de dispositivo', badge: 'badge-info' },
  // Support
  'ticket.create': { text: 'Creacion de ticket', badge: 'badge-success' },
  'ticket.assign': { text: 'Asignacion de ticket', badge: 'badge-info' },
  'ticket.start': { text: 'Inicio de ticket', badge: 'badge-info' },
  'ticket.finish': { text: 'Finalizacion de ticket', badge: 'badge-success' },
  'ticket.resolve': { text: 'Resolucion de ticket', badge: 'badge-success' },
  'ticket.close': { text: 'Cierre de ticket', badge: 'badge-gray' },
  'technician.create': { text: 'Registro de tecnico', badge: 'badge-success' },
  'technician.status': { text: 'Estado de tecnico', badge: 'badge-warning' },
  'work_order.create': { text: 'Creacion orden de trabajo', badge: 'badge-success' },
  'work_order.update': { text: 'Edicion orden de trabajo', badge: 'badge-info' },
  'work_order.delete': { text: 'Eliminacion orden de trabajo', badge: 'badge-danger' },
  'work_order.start': { text: 'Inicio orden de trabajo', badge: 'badge-info' },
  'work_order.finish': { text: 'Cierre orden de trabajo', badge: 'badge-success' },
  // Comms & Reports
  'whatsapp.send': { text: 'Envio WhatsApp', badge: 'badge-info' },
  'ai_agent.create': { text: 'Creacion agente IA', badge: 'badge-violet' },
  'report.refresh': { text: 'Actualizacion reporte', badge: 'badge-info' },
};

export function auditActionLabel(action: string | null | undefined): Label {
  if (!action) {
    return { text: 'Accion', badge: 'badge-gray' };
  }
  if (ACTION_LABELS[action]) {
    return ACTION_LABELS[action];
  }
  if (action.endsWith('.delete')) {
    return { text: action, badge: 'badge-danger' };
  }
  if (action.endsWith('.create') || action.endsWith('.register')) {
    return { text: action, badge: 'badge-success' };
  }
  return { text: action, badge: 'badge-info' };
}

export interface ParsedAuditField {
  key: string;
  label: string;
  value: string;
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
  downloadMbps: 'Bajada Mbps',
  uploadMbps: 'Subida Mbps',
  brandPrimary: 'Color primario',
  brandAccent: 'Color acento',
  templateName: 'Plantilla',
  rxPowerDbm: 'Potencia RX',
};

const HIDDEN_IN_PREVIEW = new Set(['password', 'apiPassword', 'passwordHash', 'secret', 'token']);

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
    const value = match[2].trim();
    if (!value || value === 'null' || HIDDEN_IN_PREVIEW.has(key)) {
      continue;
    }
    fields.push({
      key,
      label: FIELD_LABELS[key] ?? key,
      value,
    });
  }

  return fields;
}
