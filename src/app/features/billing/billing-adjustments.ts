import { Client, Invoice, Plan, Tenant } from '../../core/models';
import { cop } from '../../shared/format';

export type RecurringRuleKind = 'FIXED_PRICE' | 'AMOUNT_OFF' | 'PERCENT_OFF';

/** Descuento o tarifa especial aplicable a TODOS los periodos de un cliente. */
export interface RecurringClientRule {
  kind: RecurringRuleKind;
  value: number;
  note?: string;
}

export type OneTimeKind = 'NONE' | 'AMOUNT_OFF' | 'PERCENT_OFF' | 'CUSTOM_AMOUNT';

/** Ajuste puntual aplicable SOLO al periodo actual antes de ejecutar la corrida. */
export interface PeriodClientOverride {
  /** Numero de periodos a cobrar en esta factura (1 = normal, 2 = dos periodos, etc.). */
  periodsCount: number;
  /** Si es true, suma el saldo pendiente exacto de facturas anteriores impagas. */
  includeUnpaidBalance: boolean;
  /** Descuento o valor manual solo para el periodo actual. */
  oneTimeKind: OneTimeKind;
  oneTimeValue: number;
  note?: string;
}

export type RecurringRuleMap = Record<string, RecurringClientRule>;
export type PeriodOverrideMap = Record<string, PeriodClientOverride>;

export interface BillingTag {
  text: string;
  tone: 'violet' | 'warning' | 'success' | 'info' | 'danger';
}

export interface ClientBillingPreview {
  client: Client;
  plan: Plan;
  /** Precio de catalogo del plan mensual. */
  planPrice: number;
  /** Valor mensual efectivo del cliente (tras aplicar tarifa/descuento permanente). */
  monthlyRate: number;
  /** Facturas impagas (PENDING / OVERDUE) de periodos anteriores al actual. */
  unpaidPreviousCount: number;
  unpaidPreviousAmount: number;
  unpaidPreviousPeriods: string[];
  /** Si el cliente ya tiene factura emitida en el periodo actual. */
  alreadyInvoiced: boolean;
  recurringRule: RecurringClientRule | null;
  periodOverride: PeriodClientOverride | null;
  /** Monto final a facturar en el periodo actual. */
  finalAmount: number;
  /** true cuando el monto final difiere del precio de catalogo del plan. */
  isCustomized: boolean;
  /** true si el monto resultante es menor a 1 COP. */
  invalidAmount: boolean;
  tags: BillingTag[];
}

const RECURRING_STORAGE_PREFIX = 'dd_billing_recurring_rules:';
const PERIOD_STORAGE_PREFIX = 'dd_billing_period_overrides:';

const VALID_RECURRING_KINDS: RecurringRuleKind[] = ['FIXED_PRICE', 'AMOUNT_OFF', 'PERCENT_OFF'];
const VALID_ONETIME_KINDS: OneTimeKind[] = ['NONE', 'AMOUNT_OFF', 'PERCENT_OFF', 'CUSTOM_AMOUNT'];

function recurringStorageKey(tenantSlug: string | null | undefined): string {
  return `${RECURRING_STORAGE_PREFIX}${tenantSlug || 'default'}`;
}

function periodStorageKey(tenantSlug: string | null | undefined, period: string): string {
  return `${PERIOD_STORAGE_PREFIX}${tenantSlug || 'default'}:${period}`;
}

export function sanitizeRecurringRule(raw: unknown): RecurringClientRule | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const kind = obj['kind'];
  const value = Number(obj['value']);
  if (
    typeof kind !== 'string' ||
    !VALID_RECURRING_KINDS.includes(kind as RecurringRuleKind) ||
    !Number.isFinite(value) ||
    value < 0
  ) {
    return null;
  }
  if (kind === 'PERCENT_OFF' && value > 100) {
    return null;
  }
  const note = typeof obj['note'] === 'string' && obj['note'].trim() ? obj['note'].trim() : undefined;
  return {
    kind: kind as RecurringRuleKind,
    value: Math.round(value * 100) / 100,
    ...(note ? { note } : {}),
  };
}

export function sanitizeRecurringRuleMap(raw: unknown): RecurringRuleMap {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const out: RecurringRuleMap = {};
  for (const [clientId, entry] of Object.entries(raw as Record<string, unknown>)) {
    const clean = sanitizeRecurringRule(entry);
    if (clientId && clean) {
      out[clientId] = clean;
    }
  }
  return out;
}

export function sanitizePeriodOverride(raw: unknown): PeriodClientOverride | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const periodsCount = Math.max(1, Math.min(24, Math.floor(Number(obj['periodsCount'] ?? 1))));
  const includeUnpaidBalance = Boolean(obj['includeUnpaidBalance']);
  const oneTimeKind =
    typeof obj['oneTimeKind'] === 'string' &&
    VALID_ONETIME_KINDS.includes(obj['oneTimeKind'] as OneTimeKind)
      ? (obj['oneTimeKind'] as OneTimeKind)
      : 'NONE';
  const rawVal = Number(obj['oneTimeValue'] ?? 0);
  const oneTimeValue =
    oneTimeKind === 'NONE' || !Number.isFinite(rawVal) || rawVal < 0
      ? 0
      : Math.round(rawVal * 100) / 100;
  if (oneTimeKind === 'PERCENT_OFF' && oneTimeValue > 100) {
    return null;
  }
  const note = typeof obj['note'] === 'string' && obj['note'].trim() ? obj['note'].trim() : undefined;

  const hasOneTimeEffect =
    oneTimeKind === 'CUSTOM_AMOUNT' || (oneTimeKind !== 'NONE' && oneTimeValue > 0);
  const isNoop = periodsCount === 1 && !includeUnpaidBalance && !hasOneTimeEffect;
  if (isNoop) {
    return null;
  }

  return {
    periodsCount,
    includeUnpaidBalance,
    oneTimeKind: oneTimeValue === 0 && oneTimeKind !== 'CUSTOM_AMOUNT' ? 'NONE' : oneTimeKind,
    oneTimeValue,
    ...(note ? { note } : {}),
  };
}

export function sanitizePeriodOverrideMap(raw: unknown): PeriodOverrideMap {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const out: PeriodOverrideMap = {};
  for (const [clientId, entry] of Object.entries(raw as Record<string, unknown>)) {
    const clean = sanitizePeriodOverride(entry);
    if (clientId && clean) {
      out[clientId] = clean;
    }
  }
  return out;
}

/**
 * Extrae las tarifas/descuentos permanentes desde `tenant_module.config.clientBillingRules`
 * en el modulo `billing`.
 */
export function extractTenantRecurringRules(tenant: Tenant | null | undefined): RecurringRuleMap | null {
  const billingMod = tenant?.modules?.find((m) => m.moduleKey === 'billing');
  const raw = billingMod?.config?.['clientBillingRules'];
  if (raw && typeof raw === 'object') {
    return sanitizeRecurringRuleMap(raw);
  }
  return null;
}

export function loadRecurringRules(
  tenantSlug: string | null | undefined,
  tenant?: Tenant | null,
): RecurringRuleMap {
  const fromBackend = extractTenantRecurringRules(tenant);
  if (fromBackend) {
    cacheRecurringRules(tenantSlug, fromBackend);
    return fromBackend;
  }
  try {
    const raw = localStorage.getItem(recurringStorageKey(tenantSlug));
    return raw ? sanitizeRecurringRuleMap(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function cacheRecurringRules(
  tenantSlug: string | null | undefined,
  rules: RecurringRuleMap,
): void {
  try {
    localStorage.setItem(recurringStorageKey(tenantSlug), JSON.stringify(rules));
  } catch {
    // Almacenamiento local no disponible
  }
}

export function loadPeriodOverrides(
  tenantSlug: string | null | undefined,
  period: string,
): PeriodOverrideMap {
  try {
    const raw = localStorage.getItem(periodStorageKey(tenantSlug, period));
    return raw ? sanitizePeriodOverrideMap(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function savePeriodOverrides(
  tenantSlug: string | null | undefined,
  period: string,
  overrides: PeriodOverrideMap,
): void {
  try {
    if (Object.keys(overrides).length === 0) {
      localStorage.removeItem(periodStorageKey(tenantSlug, period));
    } else {
      localStorage.setItem(periodStorageKey(tenantSlug, period), JSON.stringify(overrides));
    }
  } catch {
    // Almacenamiento local no disponible
  }
}

/** Calcula la tarifa mensual de un cliente aplicando su regla permanente (si existe). */
export function computeMonthlyRate(planPrice: number, rule: RecurringClientRule | null): number {
  const base = Math.max(0, Math.round(Number(planPrice ?? 0)));
  if (!rule) {
    return base;
  }
  switch (rule.kind) {
    case 'FIXED_PRICE':
      return Math.round(rule.value);
    case 'AMOUNT_OFF':
      return Math.round(base - rule.value);
    case 'PERCENT_OFF':
      return Math.round(base * (1 - rule.value / 100));
  }
}

/** Calcula el valor final a facturar en el periodo actual combinando regla permanente y ajuste puntual. */
export function computeFinalBillingAmount(
  planPrice: number,
  recurringRule: RecurringClientRule | null,
  periodOverride: PeriodClientOverride | null,
  unpaidPreviousAmount: number,
): { monthlyRate: number; finalAmount: number } {
  const monthlyRate = computeMonthlyRate(planPrice, recurringRule);
  if (!periodOverride) {
    return { monthlyRate, finalAmount: monthlyRate };
  }

  const periodsCount = Math.max(1, Math.floor(periodOverride.periodsCount || 1));
  const unpaidAdd = periodOverride.includeUnpaidBalance
    ? Math.max(0, Math.round(unpaidPreviousAmount))
    : 0;
  const subtotal = monthlyRate * periodsCount + unpaidAdd;

  switch (periodOverride.oneTimeKind) {
    case 'NONE':
      return { monthlyRate, finalAmount: Math.round(subtotal) };
    case 'AMOUNT_OFF':
      return { monthlyRate, finalAmount: Math.round(subtotal - periodOverride.oneTimeValue) };
    case 'PERCENT_OFF':
      return {
        monthlyRate,
        finalAmount: Math.round(subtotal * (1 - periodOverride.oneTimeValue / 100)),
      };
    case 'CUSTOM_AMOUNT':
      return { monthlyRate, finalAmount: Math.round(periodOverride.oneTimeValue) };
  }
}

export function describeRecurringRule(rule: RecurringClientRule): string {
  switch (rule.kind) {
    case 'FIXED_PRICE':
      return `Tarifa fija ${cop(rule.value)} · todos los periodos`;
    case 'AMOUNT_OFF':
      return `-${cop(rule.value)} · todos los periodos`;
    case 'PERCENT_OFF':
      return `-${rule.value}% · todos los periodos`;
  }
}

/** Construye la lista de pre-facturacion para todos los clientes activos con plan asignado. */
export function buildBillingPreviews(
  clients: Client[],
  plans: Plan[],
  invoices: Invoice[],
  currentPeriod: string,
  recurringRules: RecurringRuleMap,
  periodOverrides: PeriodOverrideMap,
): ClientBillingPreview[] {
  const plansById = new Map(plans.map((p) => [p.id, p]));
  const invoicedInCurrent = new Set(
    invoices.filter((inv) => inv.period === currentPeriod).map((inv) => inv.clientId),
  );

  const unpaidByClient = new Map<string, Invoice[]>();
  for (const inv of invoices) {
    if (inv.period < currentPeriod && (inv.status === 'PENDING' || inv.status === 'OVERDUE')) {
      const list = unpaidByClient.get(inv.clientId) ?? [];
      list.push(inv);
      unpaidByClient.set(inv.clientId, list);
    }
  }

  const previews: ClientBillingPreview[] = [];

  for (const client of clients) {
    if (client.status !== 'ACTIVE' || !client.planId) {
      continue;
    }
    const plan = plansById.get(client.planId);
    if (!plan) {
      continue;
    }

    const planPrice = Math.max(0, Math.round(Number(plan.price ?? 0)));
    const unpaid = (unpaidByClient.get(client.id) ?? []).sort((a, b) =>
      a.period.localeCompare(b.period),
    );
    const unpaidPreviousCount = unpaid.length;
    const unpaidPreviousAmount = unpaid.reduce((sum, inv) => sum + Number(inv.amount ?? 0), 0);
    const unpaidPreviousPeriods = unpaid.map((inv) => inv.period);

    const recurringRule = recurringRules[client.id] ?? null;
    const periodOverride = periodOverrides[client.id] ?? null;
    const { monthlyRate, finalAmount } = computeFinalBillingAmount(
      planPrice,
      recurringRule,
      periodOverride,
      unpaidPreviousAmount,
    );

    const tags: BillingTag[] = [];
    if (recurringRule) {
      tags.push({ text: describeRecurringRule(recurringRule), tone: 'violet' });
    }
    if (periodOverride) {
      if (periodOverride.periodsCount > 1) {
        tags.push({
          text: `${periodOverride.periodsCount} periodos (este mes)`,
          tone: 'warning',
        });
      }
      if (periodOverride.includeUnpaidBalance && unpaidPreviousAmount > 0) {
        tags.push({
          text: `+ saldo anterior (${cop(unpaidPreviousAmount)})`,
          tone: 'warning',
        });
      }
      if (periodOverride.oneTimeKind === 'AMOUNT_OFF' && periodOverride.oneTimeValue > 0) {
        tags.push({
          text: `-${cop(periodOverride.oneTimeValue)} solo este periodo`,
          tone: 'success',
        });
      } else if (periodOverride.oneTimeKind === 'PERCENT_OFF' && periodOverride.oneTimeValue > 0) {
        tags.push({
          text: `-${periodOverride.oneTimeValue}% solo este periodo`,
          tone: 'success',
        });
      } else if (periodOverride.oneTimeKind === 'CUSTOM_AMOUNT') {
        tags.push({
          text: `Valor manual ${cop(periodOverride.oneTimeValue)} este periodo`,
          tone: 'info',
        });
      }
    }

    previews.push({
      client,
      plan,
      planPrice,
      monthlyRate,
      unpaidPreviousCount,
      unpaidPreviousAmount,
      unpaidPreviousPeriods,
      alreadyInvoiced: invoicedInCurrent.has(client.id),
      recurringRule,
      periodOverride,
      finalAmount,
      isCustomized: finalAmount !== planPrice,
      invalidAmount: !Number.isFinite(finalAmount) || finalAmount < 0,
      tags,
    });
  }

  return previews.sort((a, b) => {
    if (a.alreadyInvoiced !== b.alreadyInvoiced) {
      return a.alreadyInvoiced ? 1 : -1;
    }
    if (a.isCustomized !== b.isCustomized) {
      return a.isCustomized ? -1 : 1;
    }
    if ((a.unpaidPreviousCount > 0) !== (b.unpaidPreviousCount > 0)) {
      return a.unpaidPreviousCount > 0 ? -1 : 1;
    }
    return a.client.fullName.localeCompare(b.client.fullName, 'es');
  });
}
