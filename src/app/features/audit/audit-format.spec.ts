import {
  auditActionLabel,
  auditModuleMeta,
  parseAuditDetail,
  previewAuditFields,
  relativeAuditTime,
} from './audit-format';

describe('audit-format', () => {
  it('traduce acciones conocidas a etiquetas legibles en espanol con icono', () => {
    expect(auditActionLabel('client.create').text).toBe('Creacion de cliente');
    expect(auditActionLabel('payment.manual').text).toBe('Registro de pago manual');
    expect(auditActionLabel('equipment.create').text).toBe('Registro de dispositivo');
    expect(auditActionLabel('user.create').text).toBe('Creacion de usuario');
    expect(auditActionLabel('payment.manual').icon).toContain('fa-');
  });

  it('extrae pares clave-valor del detalle Java, formatea booleanos y oculta credenciales', () => {
    const raw =
      '[CreateClientRequest[clientCode=CLI-001, fullName=Juan Perez, document=102030, enabled=true, phone=null, password=***]]';
    const fields = parseAuditDetail(raw);

    expect(fields).toEqual([
      { key: 'clientCode', label: 'Codigo', value: 'CLI-001', isUuid: false },
      { key: 'fullName', label: 'Nombre', value: 'Juan Perez', isUuid: false },
      { key: 'document', label: 'Documento', value: '102030', isUuid: false },
      { key: 'enabled', label: 'Habilitado', value: 'Si', isUuid: false },
    ]);
  });

  it('prioriza campos legibles sobre UUIDs en el resumen rapido', () => {
    const raw =
      '[ManualPaymentRequest[invoiceId=11111111-2222-3333-4444-555555555555, method=NEQUI, externalReference=REF-DD-000001]]';
    const preview = previewAuditFields(raw, 2);
    expect(preview.map((f) => f.key)).toEqual(['method', 'externalReference']);
  });

  it('calcula tiempo relativo legible', () => {
    const now = Date.parse('2026-12-02T15:00:00Z');
    expect(relativeAuditTime('2026-12-02T14:59:40Z', now)).toBe('Hace un momento');
    expect(relativeAuditTime('2026-12-02T14:45:00Z', now)).toBe('Hace 15 min');
    expect(relativeAuditTime('2026-12-02T12:00:00Z', now)).toBe('Hace 3 h');
    expect(relativeAuditTime('2026-12-01T12:00:00Z', now)).toBe('Ayer');
  });

  it('resuelve metadatos del modulo', () => {
    expect(auditModuleMeta('billing').label).toBe('Facturacion y Pagos');
    expect(auditModuleMeta('network').label).toBe('Red y Dispositivos');
  });
});
