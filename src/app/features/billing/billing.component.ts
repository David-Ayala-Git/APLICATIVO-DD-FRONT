import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { catchError, of } from 'rxjs';

import { BillingApi, CrmApi } from '../../core/api';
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

type StatusFilter = InvoiceStatus | 'ALL';

/**
 * Facturacion: corrida masiva del periodo, factura manual, edicion/eliminacion
 * restringida al periodo actual (los periodos cerrados son inmutables) y cartera.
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
    amount: [0, [Validators.required, Validators.min(1)]],
    dueDate: [defaultDueDate(), Validators.required],
  });

  protected readonly editForm = this.fb.nonNullable.group({
    planId: [''],
    amount: [0, [Validators.required, Validators.min(1)]],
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

  protected openCreate(): void {
    this.form.reset({
      clientId: this.clients.value()[0]?.id ?? '',
      planId: '',
      period: currentPeriod(),
      amount: 0,
      dueDate: defaultDueDate(),
    });
    this.creating.set(true);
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

  /** Al elegir plan, precargamos su precio: es el caso normal. */
  protected onPlanChange(planId: string): void {
    const plan = this.plans.value().find((p) => p.id === planId);
    if (plan) {
      this.form.controls.amount.setValue(Number(plan.price));
    }
  }

  protected onEditPlanChange(planId: string): void {
    const plan = this.plans.value().find((p) => p.id === planId);
    if (plan) {
      this.editForm.controls.amount.setValue(Number(plan.price));
    }
  }

  protected closeModals(): void {
    this.creating.set(false);
    this.editing.set(null);
    this.deleting.set(null);
    this.confirmRun.set(false);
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

  /** Corrida mensual: el backend decide a quien facturar y que omitir. */
  protected runBilling(): void {
    if (this.running()) {
      return;
    }
    this.running.set(true);
    this.api.runBilling().subscribe({
      next: (result) => {
        this.running.set(false);
        this.confirmRun.set(false);
        this.toast.success(
          `Periodo ${result.period}: ${result.invoicesCreated} facturas creadas, ` +
            `${result.invoicesSkipped} omitidas de ${result.clientsEvaluated} clientes.`,
        );
        this.invoices.reload();
      },
      error: (err: unknown) => {
        this.running.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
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
