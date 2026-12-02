import { auditActionLabel, auditModuleMeta, parseAuditDetail } from './audit-format';

describe('audit-format', () => {
  it('traduce acciones conocidas a etiquetas legibles en espanol', () => {
    expect(auditActionLabel('client.create').text).toBe('Creacion de cliente');
    expect(auditActionLabel('payment.manual').text).toBe('Registro de pago manual');
    expect(auditActionLabel('equipment.create').text).toBe('Registro de dispositivo');
    expect(auditActionLabel('user.create').text).toBe('Creacion de usuario');
  });

  it('extrae pares clave-valor del detalle Java y oculta nulos y credenciales', () => {
    const raw =
      '[CreateClientRequest[clientCode=CLI-001, fullName=Juan Perez, document=102030, phone=null, password=***]]';
    const fields = parseAuditDetail(raw);

    expect(fields).toEqual([
      { key: 'clientCode', label: 'Codigo', value: 'CLI-001' },
      { key: 'fullName', label: 'Nombre', value: 'Juan Perez' },
      { key: 'document', label: 'Documento', value: '102030' },
    ]);
  });

  it('resuelve metadatos del modulo', () => {
    expect(auditModuleMeta('billing').label).toBe('Facturacion y Pagos');
    expect(auditModuleMeta('network').label).toBe('Red y Dispositivos');
  });
});
