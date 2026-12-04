import { describe, expect, it } from 'vitest';

import { Client, Invoice, Plan, Tenant } from '../../core/models';
import {
  buildBillingPreviews,
  computeFinalBillingAmount,
  computeMonthlyRate,
  extractTenantRecurringRules,
  sanitizePeriodOverride,
  sanitizeRecurringRule,
} from './billing-adjustments';

const samplePlans: Plan[] = [
  {
    id: 'plan-1',
    name: 'Fibra 100M',
    downMbps: 100,
    upMbps: 50,
    technology: 'FIBRA',
    price: 80000,
    createdAt: '2026-01-01T00:00:00Z',
  },
];

const sampleClients: Client[] = [
  {
    id: 'c-1',
    clientCode: '0001',
    fullName: 'Ana Mora',
    document: '1001',
    phone: null,
    address: null,
    planId: 'plan-1',
    status: 'ACTIVE',
    ipAddress: null,
    onuSerial: null,
    routerId: null,
    pppoeUser: null,
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'c-2',
    clientCode: '0002',
    fullName: 'Luis Descuento',
    document: '1002',
    phone: null,
    address: null,
    planId: 'plan-1',
    status: 'ACTIVE',
    ipAddress: null,
    onuSerial: null,
    routerId: null,
    pppoeUser: null,
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'c-3',
    clientCode: '0003',
    fullName: 'Carlos Retirado',
    document: '1003',
    phone: null,
    address: null,
    planId: 'plan-1',
    status: 'RETIRED',
    ipAddress: null,
    onuSerial: null,
    routerId: null,
    pppoeUser: null,
    createdAt: '2026-01-01T00:00:00Z',
  },
];

const sampleInvoices: Invoice[] = [
  {
    id: 'inv-1',
    clientId: 'c-1',
    planId: 'plan-1',
    period: '2026-11',
    amount: 80000,
    status: 'OVERDUE',
    dueDate: '2026-11-15',
    issuedAt: '2026-11-01T00:00:00Z',
    cufe: null,
    pdfUrl: null,
    xmlUrl: null,
    einvoiceStatus: 'NOT_ISSUED',
    einvoiceError: null,
  },
];

describe('billing-adjustments', () => {
  it('computes permanent recurring discounts (fixed price, amount off, percent off)', () => {
    expect(computeMonthlyRate(80000, { kind: 'FIXED_PRICE', value: 65000 })).toBe(65000);
    expect(computeMonthlyRate(80000, { kind: 'AMOUNT_OFF', value: 15000 })).toBe(65000);
    expect(computeMonthlyRate(80000, { kind: 'PERCENT_OFF', value: 25 })).toBe(60000);
  });

  it('computes multi-period charges, unpaid balance inclusion, and one-time period discounts', () => {
    // 2 periodos por mora sobre tarifa normal
    expect(
      computeFinalBillingAmount(
        80000,
        null,
        { periodsCount: 2, includeUnpaidBalance: false, oneTimeKind: 'NONE', oneTimeValue: 0 },
        80000,
      ).finalAmount,
    ).toBe(160000);

    // Descuento permanente ($65.000) + cobrar 2 periodos ($130.000) + descuento puntual ($10.000) = $120.000
    expect(
      computeFinalBillingAmount(
        80000,
        { kind: 'FIXED_PRICE', value: 65000 },
        {
          periodsCount: 2,
          includeUnpaidBalance: false,
          oneTimeKind: 'AMOUNT_OFF',
          oneTimeValue: 10000,
        },
        0,
      ).finalAmount,
    ).toBe(120000);

    // Sumar saldo pendiente exacto de facturas anteriores impagas
    expect(
      computeFinalBillingAmount(
        80000,
        null,
        { periodsCount: 1, includeUnpaidBalance: true, oneTimeKind: 'NONE', oneTimeValue: 0 },
        75000,
      ).finalAmount,
    ).toBe(155000);

    // Valor manual exacto solo para este periodo
    expect(
      computeFinalBillingAmount(
        80000,
        null,
        {
          periodsCount: 1,
          includeUnpaidBalance: false,
          oneTimeKind: 'CUSTOM_AMOUNT',
          oneTimeValue: 50000,
        },
        0,
      ).finalAmount,
    ).toBe(50000);
  });

  it('builds previews only for active clients with plan, detecting previous unpaid invoices and adjustments', () => {
    const previews = buildBillingPreviews(
      sampleClients,
      samplePlans,
      sampleInvoices,
      '2026-12',
      { 'c-2': { kind: 'FIXED_PRICE', value: 60000 } },
      {
        'c-1': {
          periodsCount: 2,
          includeUnpaidBalance: false,
          oneTimeKind: 'NONE',
          oneTimeValue: 0,
        },
      },
    );

    // Retirado (c-3) queda excluido
    expect(previews).toHaveLength(2);

    const ana = previews.find((p) => p.client.id === 'c-1')!;
    expect(ana.unpaidPreviousCount).toBe(1);
    expect(ana.unpaidPreviousAmount).toBe(80000);
    expect(ana.finalAmount).toBe(160000);
    expect(ana.isCustomized).toBe(true);

    const luis = previews.find((p) => p.client.id === 'c-2')!;
    expect(luis.monthlyRate).toBe(60000);
    expect(luis.finalAmount).toBe(60000);
    expect(luis.isCustomized).toBe(true);
  });

  it('allows zero adjustments (0 COP / 100% off) while rejecting negative or invalid rules', () => {
    expect(sanitizeRecurringRule({ kind: 'PERCENT_OFF', value: 100 })).toEqual({
      kind: 'PERCENT_OFF',
      value: 100,
    });
    expect(sanitizeRecurringRule({ kind: 'FIXED_PRICE', value: 0 })).toEqual({
      kind: 'FIXED_PRICE',
      value: 0,
    });
    expect(sanitizeRecurringRule({ kind: 'FIXED_PRICE', value: -1 })).toBeNull();
    expect(sanitizeRecurringRule({ kind: 'AMOUNT_OFF', value: -500 })).toBeNull();
    expect(sanitizeRecurringRule({ kind: 'PERCENT_OFF', value: 101 })).toBeNull();

    expect(
      sanitizePeriodOverride({
        periodsCount: 1,
        includeUnpaidBalance: false,
        oneTimeKind: 'CUSTOM_AMOUNT',
        oneTimeValue: 0,
      }),
    ).toEqual({
      periodsCount: 1,
      includeUnpaidBalance: false,
      oneTimeKind: 'CUSTOM_AMOUNT',
      oneTimeValue: 0,
    });
    expect(
      sanitizePeriodOverride({
        periodsCount: 1,
        includeUnpaidBalance: false,
        oneTimeKind: 'NONE',
        oneTimeValue: 0,
      }),
    ).toBeNull();

    const zeroPreviews = buildBillingPreviews(
      sampleClients,
      samplePlans,
      [],
      '2026-12',
      { 'c-1': { kind: 'FIXED_PRICE', value: 0 } },
      {
        'c-2': {
          periodsCount: 1,
          includeUnpaidBalance: false,
          oneTimeKind: 'CUSTOM_AMOUNT',
          oneTimeValue: 0,
        },
      },
    );
    expect(zeroPreviews.find((p) => p.client.id === 'c-1')?.finalAmount).toBe(0);
    expect(zeroPreviews.find((p) => p.client.id === 'c-1')?.invalidAmount).toBe(false);
    expect(zeroPreviews.find((p) => p.client.id === 'c-2')?.finalAmount).toBe(0);
    expect(zeroPreviews.find((p) => p.client.id === 'c-2')?.invalidAmount).toBe(false);

    const negativePreviews = buildBillingPreviews(
      sampleClients,
      samplePlans,
      [],
      '2026-12',
      { 'c-1': { kind: 'AMOUNT_OFF', value: 90000 } },
      {},
    );
    expect(negativePreviews.find((p) => p.client.id === 'c-1')?.finalAmount).toBe(-10000);
    expect(negativePreviews.find((p) => p.client.id === 'c-1')?.invalidAmount).toBe(true);

    const tenant: Tenant = {
      id: 't-1',
      name: 'ISP Demo',
      slug: 'isp-demo',
      plan: 'PRO',
      status: 'ACTIVE',
      brandPrimary: null,
      brandAccent: null,
      createdAt: '2026-01-01T00:00:00Z',
      modules: [
        {
          moduleKey: 'billing',
          enabled: true,
          config: {
            manualPayments: true,
            clientBillingRules: {
              'c-2': { kind: 'AMOUNT_OFF', value: 15000, note: 'Convenio' },
              'c-bad': { kind: 'PERCENT_OFF', value: 150 },
            },
          },
        },
      ],
    };

    const extracted = extractTenantRecurringRules(tenant);
    expect(extracted).toEqual({
      'c-2': { kind: 'AMOUNT_OFF', value: 15000, note: 'Convenio' },
    });
  });
});
