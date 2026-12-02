import { describe, expect, it } from 'vitest';

import { Client, Plan } from '../../core/models';
import { buildValidatedRows, parseDelimitedText } from './client-import';

const samplePlans: Plan[] = [
  {
    id: 'plan-100',
    name: 'Fibra 100 Mbps',
    downMbps: 100,
    upMbps: 50,
    technology: 'FIBRA',
    price: 90000,
    createdAt: '2026-01-01T00:00:00Z',
  },
];

const existingClients: Client[] = [
  {
    id: 'c-1',
    clientCode: '0005',
    fullName: 'Existente Uno',
    document: '1000001',
    phone: null,
    address: null,
    planId: null,
    status: 'ACTIVE',
    ipAddress: null,
    onuSerial: null,
    routerId: null,
    pppoeUser: null,
    createdAt: '2026-01-01T00:00:00Z',
  },
];

describe('client-import', () => {
  it('parses semicolon-delimited CSV with optional code and matches plan by name', () => {
    const csv = [
      'codigo;nombre_completo;documento;telefono;direccion;plan',
      '42;Ana Perez;9001001;3101112233;Calle 1;Fibra 100 Mbps',
      ';Luis Diaz;9001002;3114445566;Calle 2;',
    ].join('\r\n');

    const matrix = parseDelimitedText(csv);
    const result = buildValidatedRows(matrix, existingClients, samplePlans);

    expect(result.error).toBeNull();
    expect(result.rows).toHaveLength(2);

    expect(result.rows[0].normalizedCode).toBe('0042');
    expect(result.rows[0].planId).toBe('plan-100');
    expect(result.rows[0].errors).toEqual([]);

    expect(result.rows[1].normalizedCode).toBeNull();
    expect(result.rows[1].fullName).toBe('Luis Diaz');
    expect(result.rows[1].errors).toEqual([]);
  });

  it('flags duplicate codes, duplicate documents, and invalid codes', () => {
    const matrix = [
      ['codigo', 'nombre', 'documento'],
      ['0005', 'Codigo Existente', '2000001'],
      ['ABC', 'Codigo Invalido', '2000002'],
      ['0010', 'Doc Existente', '1000001'],
      ['0020', 'Primero Ok', '2000003'],
      ['20', 'Duplicado En Archivo', '2000004'],
    ];

    const result = buildValidatedRows(matrix, existingClients, samplePlans);

    expect(result.rows[0].errors[0]).toContain('0005');
    expect(result.rows[1].errors[0]).toContain('digitos');
    expect(result.rows[2].errors[0]).toContain('1000001');
    expect(result.rows[3].errors).toEqual([]);
    expect(result.rows[4].errors[0]).toContain('repetido');
  });
});
