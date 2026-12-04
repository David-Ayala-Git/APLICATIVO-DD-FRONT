import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { catchError, firstValueFrom, of } from 'rxjs';

import { AuthApi, BillingApi, CrmApi } from '../../core/api';
import { AuthService } from '../../core/auth/auth.service';
import { Client, Invoice, InvoiceStatus, Plan } from '../../core/models';
import { collection } from '../../core/state/collection';
import { TenantService } from '../../core/state/tenant.service';
import { describeHttpError } from '../../core/ui/http-error';
import { ToastService } from '../../core/ui/toast.service';
import { AsyncStateComponent } from '../../shared/components/async-state.component';
import { ModalComponent } from '../../shared/components/modal.component';
import { PageHeadComponent } from '../../shared/components/page-head.component';
import { StatCardComponent } from '../../shared/components/stat-card.component';
import { TablePagerComponent } from '../../shared/components/table-pager.component';
import { RippleDirective } from '../../shared/directives/ripple.directive';
import {
  buildPeriodOptions,
  cop,
  copCompact,
  currentPeriod,
  normalize,
  periodLabel,
  shiftPeriod,
} from '../../shared/format';
import { invoiceStatusLabel } from '../../shared/labels';
import { paginate } from '../../shared/pagination';
import {
  ClientBillingPreview,
  OneTimeKind,
  PeriodClientOverride,
  PeriodOverrideMap,
  RecurringClientRule,
  RecurringRuleKind,
  RecurringRuleMap,
  buildBillingPreviews,
  cacheRecurringRules,
  computeFinalBillingAmount,
  computeMonthlyRate,
  describeRecurringRule,
  loadPeriodOverrides,
  loadRecurringRules,
  sanitizePeriodOverride,
  sanitizeRecurringRule,
  savePeriodOverrides,
} from './billing-adjustments';

type StatusFilter = InvoiceStatus | 'ALL';
type RunFilter = 'PENDING' | 'ADJUSTED' | 'OVERDUE' | 'ALL' | 'INVOICED';

/**
 * Facturacion: corrida masiva del periodo con pre-ajustes por cliente
 * (varios periodos / mora, descuentos permanentes y descuentos puntuales),
 * factura manual, edicion/eliminacion restringida al periodo actual y cartera.
 */
@Component({
  selector: 'app-billing',
  imports: [
    DatePipe,
    ReactiveFormsModule,
    PageHeadComponent,
    StatCardComponent,
    AsyncStateComponent,
    ModalComponent,
    TablePagerComponent,
    RippleDirective,
  ],
  templateUrl: './billing.component.html',
})
export class BillingComponent {
  private readonly api = inject(BillingApi);
  private readonly crm = inject(CrmApi);
  private readonly authApi = inject(AuthApi);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly fb = inject(FormBuilder);
  private readonly tenantService = inject(TenantService);

  /** Apagable desde Modulos -> Facturacion y pagos -> "Selector de periodos anteriores" o por rol. */
  protected readonly periodSelectorEnabled = this.tenantService.featureEnabled(
    'billing',
    'periodSelector',
  );
  protected readonly canSelectPeriod = computed(
    () => this.periodSelectorEnabled() && this.tenantService.hasAction('billing:periods'),
  );
  protected readonly canRunBilling = this.tenantService.can('billing:run');
  protected readonly canCreateInvoice = this.tenantService.can('billing:create');
  protected readonly canEditInvoice = this.tenantService.can('billing:edit');
  protected readonly canDeleteInvoice = this.tenantService.can('billing:delete');

  protected readonly invoices = collection(() => this.api.invoices(), [] as Invoice[]);
  protected readonly clients = collection(
    () => this.crm.clients().pipe(catchError(() => of([] as Client[]))),
    [] as Client[],
  );
  protected readonly plans = collection(
    () => this.crm.plans().pipe(catchError(() => of([] as Plan[]))),
    [] as Plan[],
  );

  protected readonly currentPeriodValue = currentPeriod();

  protected readonly search = signal('');
  protected readonly statusFilter = signal<StatusFilter>('ALL');
  /** Por defecto muestra solo el mes actual (p. ej. 2026-12); el usuario puede cambiar a meses anteriores. */
  protected readonly periodFilter = signal<string>(this.currentPeriodValue);
  protected readonly creating = signal(false);
  protected readonly editing = signal<Invoice | null>(null);
  protected readonly deleting = signal<Invoice | null>(null);
  protected readonly confirmRun = signal(false);
  protected readonly saving = signal(false);
  protected readonly running = signal(false);
  protected readonly savingRule = signal(false);

  // ---------- Pre-facturacion y ajustes por cliente ----------
  protected readonly recurringRules = signal<RecurringRuleMap>({});
  protected readonly periodOverrides = signal<PeriodOverrideMap>({});
  protected readonly runSearch = signal('');
  protected readonly runFilter = signal<RunFilter>('PENDING');
  protected readonly runDueDate = signal(defaultDueDate());
  protected readonly adjustingClientId = signal<string | null>(null);
  protected readonly runProgress = signal({ done: 0, total: 0 });

  private readonly syncBillingRulesEffect = effect(() => {
    const tenant = this.tenantService.tenant();
    const slug = tenant?.slug ?? this.auth.tenantSlug();
    this.recurringRules.set(loadRecurringRules(slug, tenant));
    this.periodOverrides.set(loadPeriodOverrides(slug, this.currentPeriodValue));
  });

  protected readonly runFilterOptions: { value: RunFilter; text: string }[] = [
    { value: 'PENDING', text: 'Por facturar' },
    { value: 'ADJUSTED', text: 'Con ajuste' },
    { value: 'OVERDUE', text: 'Con mora anterior' },
    { value: 'ALL', text: 'Todos' },
    { value: 'INVOICED', text: 'Ya facturados' },
  ];

  protected readonly adjForm = this.fb.nonNullable.group({
    recurringKind: ['NONE' as 'NONE' | RecurringRuleKind],
    recurringValue: [0],
    recurringNote: [''],
    periodsCount: [1, [Validators.min(1), Validators.max(24)]],
    includeUnpaidBalance: [false],
    oneTimeKind: ['NONE' as OneTimeKind],
    oneTimeValue: [0],
    oneTimeNote: [''],
  });

  private readonly adjFormValue = toSignal(this.adjForm.valueChanges, {
    initialValue: this.adjForm.getRawValue(),
  });

  protected readonly statusOptions: { value: StatusFilter; text: string }[] = [
    { value: 'ALL', text: 'Todas' },
    { value: 'PENDING', text: 'Pendientes' },
    { value: 'PAID', text: 'Pagadas' },
    { value: 'OVERDUE', text: 'Vencidas' },
    { value: 'CANCELLED', text: 'Anuladas' },
  ];

  protected readonly editableStatuses: { value: InvoiceStatus; text: string }[] = [
    { value: 'PENDING', text: 'Pendiente' },
    { value: 'PAID', text: 'Pagada' },
    { value: 'OVERDUE', text: 'Vencida' },
    { value: 'CANCELLED', text: 'Anulada' },
  ];

  protected readonly form = this.fb.nonNullable.group({
    clientId: ['', Validators.required],
    planId: [''],
    period: [currentPeriod(), [Validators.required, Validators.pattern(/^\d{4}-\d{2}$/)]],
    amount: [0, [Validators.required, Validators.min(0)]],
    dueDate: [defaultDueDate(), Validators.required],
  });

  private readonly manualClientId = toSignal(this.form.controls.clientId.valueChanges, {
    initialValue: this.form.controls.clientId.value,
  });

  protected readonly manualClientRecurringNote = computed(() => {
    const clientId = this.manualClientId();
    const rule = clientId ? this.recurringRules()[clientId] : null;
    return rule ? describeRecurringRule(rule) : null;
  });

  protected readonly editForm = this.fb.nonNullable.group({
    planId: [''],
    amount: [0, [Validators.required, Validators.min(0)]],
    dueDate: [defaultDueDate(), Validators.required],
    status: ['PENDING' as InvoiceStatus, Validators.required],
  });

  /** Si el selector de periodos esta deshabilitado, siempre bloquea la vista al periodo actual. */
  protected readonly activePeriod = computed(() =>
    this.canSelectPeriod() ? this.periodFilter() : this.currentPeriodValue,
  );

  protected readonly periods = computed(() =>
    buildPeriodOptions(
      [...this.invoices.value().map((i) => i.period), this.activePeriod()],
      this.currentPeriodValue,
      6,
    ),
  );

  protected readonly selectedPeriodLabel = computed(() => periodLabel(this.activePeriod()));
  protected readonly isViewingCurrentMonth = computed(
    () => this.activePeriod() === this.currentPeriodValue,
  );
  protected readonly canStepNext = computed(() => {
    const latest = this.periods()[0];
    return !!latest && this.activePeriod() < latest;
  });

  /** Facturas pertenecientes exclusivamente al mes seleccionado. */
  protected readonly periodInvoices = computed(() => {
    const period = this.activePeriod();
    return this.invoices.value().filter((inv) => inv.period === period);
  });

  /** Estadisticas calculadas sobre el mes seleccionado (no globales). */
  protected readonly stats = computed(() => {
    const rows = this.periodInvoices();
    const sum = (items: Invoice[]) => items.reduce((t, i) => t + Number(i.amount ?? 0), 0);
    const paid = rows.filter((i) => i.status === 'PAID');
    const pending = rows.filter((i) => i.status === 'PENDING');
    const overdue = rows.filter((i) => i.status === 'OVERDUE');
    return {
      total: rows.length,
      paid: paid.length,
      paidAmount: sum(paid),
      pending: pending.length,
      pendingAmount: sum(pending),
      overdue: overdue.length,
      overdueAmount: sum(overdue),
      /** Facturas ya timbradas ante la DIAN (tienen CUFE). */
      stamped: rows.filter((i) => !!i.cufe).length,
    };
  });

  protected readonly filtered = computed(() => {
    const term = normalize(this.search());
    const status = this.statusFilter();
    return this.periodInvoices()
      .filter((inv) => {
        if (status !== 'ALL' && inv.status !== status) {
          return false;
        }
        if (!term) {
          return true;
        }
        return [this.clientName(inv.clientId), inv.period, inv.cufe]
          .map((v) => normalize(v))
          .some((v) => v.includes(term));
      })
      .sort((a, b) => (a.issuedAt < b.issuedAt ? 1 : -1));
  });

  /** Vista previa de todos los clientes activos con plan para la corrida del periodo actual. */
  protected readonly runPreviews = computed(() =>
    buildBillingPreviews(
      this.clients.value(),
      this.plans.value(),
      this.invoices.value(),
      this.currentPeriodValue,
      this.recurringRules(),
      this.periodOverrides(),
    ),
  );

  protected readonly runSummary = computed(() => {
    const all = this.runPreviews();
    const pending = all.filter((r) => !r.alreadyInvoiced);
    return {
      totalEligible: all.length,
      pendingCount: pending.length,
      invoicedCount: all.length - pending.length,
      customizedCount: pending.filter((r) => r.isCustomized).length,
      unpaidClientsCount: pending.filter((r) => r.unpaidPreviousCount > 0).length,
      recurringCount: all.filter((r) => r.recurringRule !== null).length,
      estimatedTotal: pending.reduce((sum, r) => sum + (r.invalidAmount ? 0 : r.finalAmount), 0),
      hasInvalid: pending.some((r) => r.invalidAmount),
    };
  });

  protected readonly filteredRunPreviews = computed(() => {
    const term = normalize(this.runSearch());
    const filter = this.runFilter();
    return this.runPreviews().filter((row) => {
      if (filter === 'PENDING' && row.alreadyInvoiced) return false;
      if (filter === 'INVOICED' && !row.alreadyInvoiced) return false;
      if (filter === 'ADJUSTED' && !row.isCustomized && !row.recurringRule && !row.periodOverride) {
        return false;
      }
      if (filter === 'OVERDUE' && row.unpaidPreviousCount === 0) return false;
      if (!term) return true;
      return [
        row.client.clientCode,
        row.client.fullName,
        row.client.document,
        row.plan.name,
      ]
        .map((v) => normalize(v))
        .some((v) => v.includes(term));
    });
  });

  protected readonly adjustingPreview = computed<ClientBillingPreview | null>(() => {
    const id = this.adjustingClientId();
    if (!id) return null;
    return this.runPreviews().find((r) => r.client.id === id) ?? null;
  });

  /** Calculo en vivo del editor de ajuste para el cliente seleccionado. */
  protected readonly adjDraft = computed(() => {
    const target = this.adjustingPreview();
    if (!target) {
      return null;
    }
    const raw = this.adjFormValue();
    const recurringRule =
      raw.recurringKind && raw.recurringKind !== 'NONE'
        ? sanitizeRecurringRule({
            kind: raw.recurringKind,
            value: raw.recurringValue,
            note: raw.recurringNote,
          })
        : null;
    const periodOverride = sanitizePeriodOverride({
      periodsCount: raw.periodsCount,
      includeUnpaidBalance: raw.includeUnpaidBalance,
      oneTimeKind: raw.oneTimeKind,
      oneTimeValue: raw.oneTimeValue,
      note: raw.oneTimeNote,
    });
    const { monthlyRate, finalAmount } = computeFinalBillingAmount(
      target.planPrice,
      recurringRule,
      periodOverride,
      target.unpaidPreviousAmount,
    );
    const periodsCount = Math.max(1, Math.floor(Number(raw.periodsCount ?? 1)));
    const unpaidAdded = raw.includeUnpaidBalance ? target.unpaidPreviousAmount : 0;
    const recurringVal = Number(raw.recurringValue ?? 0);
    const oneTimeVal = Number(raw.oneTimeValue ?? 0);
    const recurringInvalid =
      raw.recurringKind !== 'NONE' &&
      (!Number.isFinite(recurringVal) ||
        recurringVal < 0 ||
        (raw.recurringKind === 'PERCENT_OFF' && recurringVal > 100) ||
        !recurringRule ||
        monthlyRate < 0);
    const oneTimeInvalid =
      raw.oneTimeKind === 'CUSTOM_AMOUNT'
        ? !Number.isFinite(oneTimeVal) || oneTimeVal < 0
        : raw.oneTimeKind === 'PERCENT_OFF'
          ? !Number.isFinite(oneTimeVal) || oneTimeVal < 0 || oneTimeVal > 100
          : raw.oneTimeKind === 'AMOUNT_OFF'
            ? !Number.isFinite(oneTimeVal) || oneTimeVal < 0
            : false;

    return {
      recurringRule,
      periodOverride,
      monthlyRate,
      periodsCount,
      unpaidAdded,
      finalAmount,
      invalid: recurringInvalid || oneTimeInvalid || !Number.isFinite(finalAmount) || finalAmount < 0,
    };
  });

  protected selectPeriod(period: string): void {
    if (!this.canSelectPeriod()) {
      return;
    }
    this.periodFilter.set(period);
  }

  protected stepPeriod(deltaMonths: number): void {
    if (!this.canSelectPeriod()) {
      return;
    }
    const next = shiftPeriod(this.activePeriod(), deltaMonths);
    const latest = this.periods()[0] ?? this.currentPeriodValue;
    if (deltaMonths > 0 && next > latest) {
      return;
    }
    this.periodFilter.set(next);
  }

  protected goToCurrentPeriod(): void {
    this.periodFilter.set(this.currentPeriodValue);
  }

  protected readonly pager = paginate(this.filtered, 10);

  protected clientName(clientId: string): string {
    return this.clients.value().find((c) => c.id === clientId)?.fullName ?? 'Cliente';
  }

  /** Solo las facturas del periodo actual (AAAA-MM) pueden editarse o eliminarse. */
  protected isCurrentPeriod(invoice: Invoice): boolean {
    return invoice.period === this.currentPeriodValue;
  }

  protected openRunModal(): void {
    this.runSearch.set('');
    this.runFilter.set('PENDING');
    this.runDueDate.set(defaultDueDate());
    this.adjustingClientId.set(null);
    this.runProgress.set({ done: 0, total: 0 });
    this.confirmRun.set(true);
  }

  protected openClientAdjustment(preview: ClientBillingPreview): void {
    const rec = preview.recurringRule;
    const ov = preview.periodOverride;
    this.adjForm.reset({
      recurringKind: rec ? rec.kind : 'NONE',
      recurringValue: rec ? rec.value : 0,
      recurringNote: rec?.note ?? '',
      periodsCount: ov ? ov.periodsCount : 1,
      includeUnpaidBalance: ov ? ov.includeUnpaidBalance : false,
      oneTimeKind: ov ? ov.oneTimeKind : 'NONE',
      oneTimeValue: ov ? ov.oneTimeValue : 0,
      oneTimeNote: ov?.note ?? '',
    });
    this.adjustingClientId.set(preview.client.id);
  }

  protected closeClientAdjustment(): void {
    if (this.savingRule()) {
      return;
    }
    this.adjustingClientId.set(null);
  }

  protected applyQuickPeriods(count: number): void {
    this.adjForm.patchValue({
      periodsCount: count,
      includeUnpaidBalance: false,
    });
  }

  protected applyQuickIncludeUnpaid(): void {
    this.adjForm.patchValue({
      periodsCount: 1,
      includeUnpaidBalance: true,
    });
  }

  protected async saveClientAdjustment(): Promise<void> {
    const target = this.adjustingPreview();
    const draft = this.adjDraft();
    if (!target || !draft || draft.invalid || this.savingRule()) {
      return;
    }

    const clientId = target.client.id;
    const slug = this.tenantService.tenant()?.slug ?? this.auth.tenantSlug();

    // 1. Guardar ajuste puntual para el periodo actual
    const nextOverrides: PeriodOverrideMap = { ...this.periodOverrides() };
    if (draft.periodOverride) {
      nextOverrides[clientId] = draft.periodOverride;
    } else {
      delete nextOverrides[clientId];
    }
    this.periodOverrides.set(nextOverrides);
    savePeriodOverrides(slug, this.currentPeriodValue, nextOverrides);

    // 2. Guardar tarifa/descuento permanente si cambio
    const prevRec = this.recurringRules()[clientId] ?? null;
    const nextRec = draft.recurringRule;
    const recurringChanged = JSON.stringify(prevRec) !== JSON.stringify(nextRec);

    if (recurringChanged) {
      const nextRules: RecurringRuleMap = { ...this.recurringRules() };
      if (nextRec) {
        nextRules[clientId] = nextRec;
      } else {
        delete nextRules[clientId];
      }
      await this.persistRecurringRules(nextRules);
    }

    this.adjustingClientId.set(null);
    this.toast.success(
      `Ajuste guardado para ${target.client.fullName}: valor ${cop(draft.finalAmount)}.`,
    );
  }

  protected async clearClientAdjustment(preview: ClientBillingPreview): Promise<void> {
    if (this.savingRule()) {
      return;
    }
    const clientId = preview.client.id;
    const slug = this.tenantService.tenant()?.slug ?? this.auth.tenantSlug();

    if (this.periodOverrides()[clientId]) {
      const nextOverrides: PeriodOverrideMap = { ...this.periodOverrides() };
      delete nextOverrides[clientId];
      this.periodOverrides.set(nextOverrides);
      savePeriodOverrides(slug, this.currentPeriodValue, nextOverrides);
    }

    if (this.recurringRules()[clientId]) {
      const nextRules: RecurringRuleMap = { ...this.recurringRules() };
      delete nextRules[clientId];
      await this.persistRecurringRules(nextRules);
    }

    if (this.adjustingClientId() === clientId) {
      this.adjustingClientId.set(null);
    }
    this.toast.info(`Se restablecio la tarifa normal del plan para ${preview.client.fullName}.`);
  }

  private async persistRecurringRules(nextRules: RecurringRuleMap): Promise<void> {
    const tenant = this.tenantService.tenant();
    const slug = tenant?.slug ?? this.auth.tenantSlug();
    this.recurringRules.set(nextRules);
    cacheRecurringRules(slug, nextRules);

    const role = this.auth.role();
    const canPersistToBackend = role === 'ADMIN_ISP' || role === 'SUPER_ADMIN';
    const billingMod = tenant?.modules.find((m) => m.moduleKey === 'billing');

    if (!tenant || !billingMod || !canPersistToBackend) {
      return;
    }

    const nextConfig: Record<string, unknown> = { ...(billingMod.config ?? {}) };
    if (Object.keys(nextRules).length > 0) {
      nextConfig['clientBillingRules'] = nextRules;
    } else {
      delete nextConfig['clientBillingRules'];
    }

    this.savingRule.set(true);
    try {
      const updated = await firstValueFrom(
        this.authApi.updateModule(tenant.id, 'billing', {
          enabled: billingMod.enabled,
          config: Object.keys(nextConfig).length > 0 ? nextConfig : null,
        }),
      );
      this.tenantService.replaceTenant(updated);
    } catch (err: unknown) {
      this.toast.error(
        `El ajuste quedo guardado localmente, pero no se pudo sincronizar en el servidor: ${describeHttpError(err)}`,
      );
    } finally {
      this.savingRule.set(false);
    }
  }

  protected openCreate(): void {
    const firstClient = this.clients.value()[0];
    this.form.reset({
      clientId: firstClient?.id ?? '',
      planId: '',
      period: currentPeriod(),
      amount: 0,
      dueDate: defaultDueDate(),
    });
    if (firstClient) {
      this.onClientChange(firstClient.id);
    }
    this.creating.set(true);
  }

  protected onClientChange(clientId: string): void {
    const client = this.clients.value().find((c) => c.id === clientId);
    if (!client) {
      return;
    }
    const planId = client.planId ?? '';
    this.form.controls.planId.setValue(planId);
    const plan = this.plans.value().find((p) => p.id === planId);
    if (plan) {
      const rule = this.recurringRules()[client.id] ?? null;
      const rate = computeMonthlyRate(Number(plan.price), rule);
      this.form.controls.amount.setValue(rate >= 0 ? rate : Number(plan.price));
    }
  }

  protected openEdit(invoice: Invoice): void {
    if (!this.isCurrentPeriod(invoice)) {
      this.toast.error('Solo se pueden editar facturas del periodo actual.');
      return;
    }
    this.editing.set(invoice);
    this.editForm.reset({
      planId: invoice.planId ?? '',
      amount: Number(invoice.amount),
      dueDate: invoice.dueDate ? invoice.dueDate.slice(0, 10) : defaultDueDate(),
      status: invoice.status,
    });
  }

  protected confirmDelete(invoice: Invoice): void {
    if (!this.isCurrentPeriod(invoice)) {
      this.toast.error('Solo se pueden eliminar facturas del periodo actual.');
      return;
    }
    this.deleting.set(invoice);
  }

  /** Al elegir plan, precargamos su precio (aplicando tarifa recurrente del cliente si existe). */
  protected onPlanChange(planId: string): void {
    const plan = this.plans.value().find((p) => p.id === planId);
    if (plan) {
      const clientId = this.form.controls.clientId.value;
      const rule = clientId ? (this.recurringRules()[clientId] ?? null) : null;
      const rate = computeMonthlyRate(Number(plan.price), rule);
      this.form.controls.amount.setValue(rate >= 0 ? rate : Number(plan.price));
    }
  }

  protected onEditPlanChange(planId: string): void {
    const plan = this.plans.value().find((p) => p.id === planId);
    if (plan) {
      this.editForm.controls.amount.setValue(Number(plan.price));
    }
  }

  protected closeModals(): void {
    if (this.running() || this.savingRule()) {
      return;
    }
    this.creating.set(false);
    this.editing.set(null);
    this.deleting.set(null);
    this.confirmRun.set(false);
    this.adjustingClientId.set(null);
  }

  protected save(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }
    const raw = this.form.getRawValue();
    this.saving.set(true);
    this.api
      .createInvoice({
        clientId: raw.clientId,
        planId: raw.planId || null,
        period: raw.period,
        amount: raw.amount,
        dueDate: raw.dueDate,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.creating.set(false);
          this.toast.success('Factura emitida.');
          this.invoices.reload();
        },
        error: (err: unknown) => {
          this.saving.set(false);
          this.toast.error(describeHttpError(err));
        },
      });
  }

  protected saveEdit(): void {
    const current = this.editing();
    if (!current || this.editForm.invalid || this.saving()) {
      this.editForm.markAllAsTouched();
      return;
    }
    const raw = this.editForm.getRawValue();
    this.saving.set(true);
    this.api
      .updateInvoice(current.id, {
        planId: raw.planId || null,
        amount: Number(raw.amount),
        dueDate: raw.dueDate,
        status: raw.status,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.editing.set(null);
          this.toast.success('Factura actualizada.');
          this.invoices.reload();
        },
        error: (err: unknown) => {
          this.saving.set(false);
          this.toast.error(describeHttpError(err));
        },
      });
  }

  protected removeInvoice(): void {
    const current = this.deleting();
    if (!current || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.api.deleteInvoice(current.id).subscribe({
      next: () => {
        this.saving.set(false);
        this.deleting.set(null);
        this.toast.success('Factura eliminada.');
        this.invoices.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
  }

  /**
   * Corrida mensual: primero emite las facturas de clientes con valor ajustado
   * (descuentos permanentes, descuentos puntuales o varios periodos) y luego
   * ejecuta POST /api/billing/run para el resto (el backend omite los ya facturados).
   */
  protected async runBilling(): Promise<void> {
    if (this.running() || this.savingRule()) {
      return;
    }
    if (this.runSummary().hasInvalid) {
      this.toast.error('Corrige los clientes con valor invalido antes de ejecutar la corrida.');
      return;
    }

    const pending = this.runPreviews().filter((r) => !r.alreadyInvoiced);
    const customized = pending.filter((r) => r.isCustomized);
    const dueDate = this.runDueDate() || defaultDueDate();

    this.running.set(true);
    this.runProgress.set({ done: 0, total: customized.length + 1 });

    let customCreated = 0;
    const billedClientIds = new Set<string>();

    for (let i = 0; i < customized.length; i++) {
      const row = customized[i];
      try {
        await firstValueFrom(
          this.api.createInvoice({
            clientId: row.client.id,
            planId: row.client.planId,
            period: this.currentPeriodValue,
            amount: row.finalAmount,
            dueDate,
          }),
        );
        customCreated++;
        billedClientIds.add(row.client.id);
        this.runProgress.set({ done: i + 1, total: customized.length + 1 });
      } catch (err: unknown) {
        this.running.set(false);
        this.toast.error(
          `Error al emitir factura ajustada de ${row.client.fullName}: ${describeHttpError(err)}. ` +
            'La corrida se detuvo para evitar facturar con tarifa normal.',
        );
        if (customCreated > 0) {
          this.invoices.reload();
        }
        return;
      }
    }

    try {
      const result = await firstValueFrom(this.api.runBilling());
      this.runProgress.set({ done: customized.length + 1, total: customized.length + 1 });

      // Limpiar ajustes puntuales de los clientes facturados (conservando los permanentes)
      if (billedClientIds.size > 0) {
        const slug = this.tenantService.tenant()?.slug ?? this.auth.tenantSlug();
        const remaining: PeriodOverrideMap = { ...this.periodOverrides() };
        for (const id of billedClientIds) {
          delete remaining[id];
        }
        this.periodOverrides.set(remaining);
        savePeriodOverrides(slug, this.currentPeriodValue, remaining);
      }

      this.running.set(false);
      this.confirmRun.set(false);
      this.adjustingClientId.set(null);

      const totalCreated = customCreated + result.invoicesCreated;
      const skipped = Math.max(0, result.invoicesSkipped - customCreated);
      const detail =
        customCreated > 0
          ? ` (${customCreated} con valor ajustado y ${result.invoicesCreated} con tarifa del plan)`
          : '';
      this.toast.success(
        `Periodo ${result.period}: ${totalCreated} factura(s) creada(s)${detail}, ${skipped} omitida(s).`,
      );
      this.invoices.reload();
    } catch (err: unknown) {
      this.running.set(false);
      this.toast.error(describeHttpError(err));
      if (customCreated > 0) {
        this.invoices.reload();
      }
    }
  }

  protected readonly cop = cop;
  protected readonly copCompact = copCompact;
  protected readonly periodLabel = periodLabel;
  protected readonly statusLabel = invoiceStatusLabel;
}

/** Vencimiento por defecto: 15 dias, el plazo habitual del sector. */
function defaultDueDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 15);
  return d.toISOString().slice(0, 10);
}
