import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { catchError, of } from 'rxjs';

import { BillingApi, CrmApi } from '../../core/api';
import { Client, Invoice, Payment, PaymentMethod, PaymentStatus } from '../../core/models';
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
  initials,
  normalize,
  percent,
  periodLabel,
  shiftPeriod,
  toPeriod,
} from '../../shared/format';
import { invoiceStatusLabel, paymentMethodLabel, paymentStatusLabel } from '../../shared/labels';
import { paginate } from '../../shared/pagination';

const METHODS: PaymentMethod[] = ['MANUAL', 'PSE', 'WOMPI', 'NEQUI'];

/** Metodos que se pueden registrar a mano desde la consola. Wompi y PSE se
 *  dejan exclusivamente para su webhook real: no se ofrecen aqui. */
const MANUAL_METHODS: { value: PaymentMethod; text: string; placeholder: string }[] = [
  {
    value: 'MANUAL',
    text: 'Efectivo / pago manual',
    placeholder: 'Recibo de caja N.o 1045',
  },
  {
    value: 'NEQUI',
    text: 'Nequi (manual)',
    placeholder: 'Numero de comprobante Nequi',
  },
];

interface PayableInvoice {
  invoice: Invoice;
  client: Client;
}

type StatusFilter = PaymentStatus | 'ALL';
type MethodFilter = PaymentMethod | 'ALL';

/**
 * Pagos recibidos y conciliacion, registro manual, edicion y eliminacion
 * sincronizando el estado de la factura asociada.
 */
@Component({
  selector: 'app-payments',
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
  templateUrl: './payments.component.html',
})
export class PaymentsComponent {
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
    () => this.periodSelectorEnabled() && this.tenantService.hasAction('payments:periods'),
  );

  /** Apagable desde Modulos -> Facturacion y pagos -> "Registrar pago manual". */
  protected readonly manualPaymentsEnabled = this.tenantService.featureEnabled(
    'billing',
    'manualPayments',
  );
  protected readonly canRegisterPayment = computed(
    () => this.manualPaymentsEnabled() && this.tenantService.hasAction('payments:register'),
  );
  protected readonly canEditPayment = this.tenantService.can('payments:edit');
  protected readonly canDeletePayment = this.tenantService.can('payments:delete');

  protected readonly payments = collection(() => this.api.payments(), [] as Payment[]);
  protected readonly invoices = collection(
    () => this.api.invoices().pipe(catchError(() => of([] as Invoice[]))),
    [] as Invoice[],
  );
  protected readonly clients = collection(
    () => this.crm.clients().pipe(catchError(() => of([] as Client[]))),
    [] as Client[],
  );

  protected readonly manualMethods = MANUAL_METHODS;
  protected readonly allMethods: { value: PaymentMethod; text: string }[] = [
    { value: 'MANUAL', text: 'Manual / efectivo' },
    { value: 'NEQUI', text: 'Nequi' },
    { value: 'PSE', text: 'PSE' },
    { value: 'WOMPI', text: 'Wompi' },
  ];
  protected readonly statusOptions: { value: StatusFilter; text: string }[] = [
    { value: 'ALL', text: 'Todos' },
    { value: 'CONFIRMED', text: 'Confirmados' },
    { value: 'PENDING', text: 'En proceso' },
    { value: 'FAILED', text: 'Rechazados' },
  ];
  protected readonly editableStatuses: { value: PaymentStatus; text: string }[] = [
    { value: 'CONFIRMED', text: 'Confirmado' },
    { value: 'PENDING', text: 'En proceso' },
    { value: 'FAILED', text: 'Rechazado' },
  ];

  protected readonly currentPeriodValue = currentPeriod();

  protected readonly tableSearch = signal('');
  protected readonly statusFilter = signal<StatusFilter>('ALL');
  protected readonly methodFilter = signal<MethodFilter>('ALL');
  /** Por defecto muestra solo los pagos del mes actual (p. ej. 2026-12); el usuario puede consultar otros meses. */
  protected readonly periodFilter = signal<string>(this.currentPeriodValue);

  protected readonly registering = signal(false);
  protected readonly editing = signal<Payment | null>(null);
  protected readonly deleting = signal<Payment | null>(null);
  protected readonly selectedInvoiceId = signal<string | null>(null);
  protected readonly search = signal('');
  protected readonly saving = signal(false);

  protected readonly manualForm = this.fb.nonNullable.group({
    method: ['MANUAL' as PaymentMethod, Validators.required],
    amount: [0, [Validators.required, Validators.min(1)]],
    externalReference: ['', Validators.required],
  });

  protected readonly editForm = this.fb.nonNullable.group({
    method: ['MANUAL' as PaymentMethod, Validators.required],
    amount: [0, [Validators.required, Validators.min(1)]],
    status: ['CONFIRMED' as PaymentStatus, Validators.required],
    externalReference: ['', Validators.required],
  });

  protected readonly methodValue = signal<PaymentMethod>('MANUAL');

  /** Mes al que corresponde el pago: fecha de pago (paidAt) o, si aun no tiene fecha, el periodo de su factura. */
  protected paymentPeriod(payment: Payment): string | null {
    return (
      toPeriod(payment.paidAt) ??
      this.invoices.value().find((i) => i.id === payment.invoiceId)?.period ??
      null
    );
  }

  /** Si el selector de periodos esta deshabilitado, siempre bloquea la vista al periodo actual. */
  protected readonly activePeriod = computed(() =>
    this.canSelectPeriod() ? this.periodFilter() : this.currentPeriodValue,
  );

  protected readonly periods = computed(() =>
    buildPeriodOptions(
      [...this.payments.value().map((p) => this.paymentPeriod(p)), this.activePeriod()],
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

  /** Pagos correspondientes exclusivamente al mes seleccionado. */
  protected readonly periodPayments = computed(() => {
    const period = this.activePeriod();
    return this.payments.value().filter((p) => this.paymentPeriod(p) === period);
  });

  /** Estadisticas del mes seleccionado (no globales). */
  protected readonly stats = computed(() => {
    const rows = this.periodPayments();
    const confirmed = rows.filter((p) => p.status === 'CONFIRMED');
    return {
      total: rows.length,
      confirmed: confirmed.length,
      confirmedAmount: confirmed.reduce((t, p) => t + Number(p.amount ?? 0), 0),
      pending: rows.filter((p) => p.status === 'PENDING').length,
      failed: rows.filter((p) => p.status === 'FAILED').length,
    };
  });

  /** Reparto del recaudo confirmado por medio de pago en el mes seleccionado. */
  protected readonly byMethod = computed(() => {
    const confirmed = this.periodPayments().filter((p) => p.status === 'CONFIRMED');
    const total = confirmed.reduce((t, p) => t + Number(p.amount ?? 0), 0);
    return METHODS.map((method) => {
      const rows = confirmed.filter((p) => p.method === method);
      const amount = rows.reduce((t, p) => t + Number(p.amount ?? 0), 0);
      return {
        method,
        label: paymentMethodLabel(method),
        count: rows.length,
        amount,
        share: total > 0 ? (amount / total) * 100 : 0,
      };
    }).sort((a, b) => b.amount - a.amount);
  });

  protected readonly recent = computed(() => {
    const term = normalize(this.tableSearch());
    const status = this.statusFilter();
    const method = this.methodFilter();
    return [...this.periodPayments()]
      .filter((p) => {
        if (status !== 'ALL' && p.status !== status) {
          return false;
        }
        if (method !== 'ALL' && p.method !== method) {
          return false;
        }
        if (!term) {
          return true;
        }
        return [p.externalReference, this.clientOf(p), this.periodOf(p)]
          .map((v) => normalize(v))
          .some((v) => v.includes(term));
      })
      .sort((a, b) => ((a.paidAt ?? '') < (b.paidAt ?? '') ? 1 : -1));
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

  protected readonly pager = paginate(this.recent, 10);

  protected readonly payable = computed<PayableInvoice[]>(() => {
    const clientsById = new Map(this.clients.value().map((c) => [c.id, c]));
    return this.invoices
      .value()
      .filter((inv) => inv.status === 'PENDING' || inv.status === 'OVERDUE')
      .map((invoice) => {
        const client = clientsById.get(invoice.clientId);
        return client ? { invoice, client } : null;
      })
      .filter((row): row is PayableInvoice => row !== null)
      .sort((a, b) => {
        if (a.invoice.status !== b.invoice.status) {
          return a.invoice.status === 'OVERDUE' ? -1 : 1;
        }
        return a.invoice.dueDate < b.invoice.dueDate ? -1 : 1;
      });
  });

  protected readonly filteredPayable = computed(() => {
    const term = normalize(this.search());
    if (!term) {
      return this.payable();
    }
    return this.payable().filter((row) =>
      [row.client.fullName, row.client.document, row.invoice.period]
        .map((v) => normalize(v))
        .some((v) => v.includes(term)),
    );
  });

  protected readonly selected = computed<PayableInvoice | null>(() => {
    const id = this.selectedInvoiceId();
    return this.payable().find((row) => row.invoice.id === id) ?? null;
  });

  protected readonly selectedMethod = computed(
    () => this.manualMethods.find((m) => m.value === this.methodValue())!,
  );

  /** Cliente del pago, resuelto a traves de la factura asociada. */
  protected clientOf(payment: Payment): string {
    const invoice = this.invoices.value().find((i) => i.id === payment.invoiceId);
    if (!invoice) {
      return 'Factura no encontrada';
    }
    return this.clients.value().find((c) => c.id === invoice.clientId)?.fullName ?? 'Cliente';
  }

  protected periodOf(payment: Payment): string {
    return this.invoices.value().find((i) => i.id === payment.invoiceId)?.period ?? '—';
  }

  protected openRegister(): void {
    if (!this.canRegisterPayment()) {
      return;
    }
    this.search.set('');
    this.selectedInvoiceId.set(null);
    this.methodValue.set('MANUAL');
    this.manualForm.reset({
      method: 'MANUAL',
      amount: 0,
      externalReference: this.generatePaymentReference(),
    });
    this.registering.set(true);
  }

  protected openEdit(payment: Payment): void {
    if (!this.canEditPayment()) {
      return;
    }
    this.editing.set(payment);
    this.editForm.reset({
      method: payment.method,
      amount: Number(payment.amount),
      status: payment.status,
      externalReference: payment.externalReference ?? '',
    });
  }

  protected confirmDelete(payment: Payment): void {
    if (!this.canDeletePayment()) {
      return;
    }
    this.deleting.set(payment);
  }

  protected onMethodChange(method: PaymentMethod): void {
    this.methodValue.set(method);
  }

  protected regenerateReference(): void {
    this.manualForm.controls.externalReference.setValue(this.generatePaymentReference());
  }

  /** Siguiente consecutivo en formato REF-DD-000001, REF-DD-000002, ... */
  private generatePaymentReference(): string {
    const existing = new Set<string>();
    let max = 0;

    for (const p of this.payments.value()) {
      const ref = (p.externalReference ?? '').trim().toUpperCase();
      if (!ref) {
        continue;
      }
      existing.add(ref);
      const match = /^REF-DD-(\d+)$/.exec(ref);
      if (match) {
        const num = Number(match[1]);
        if (Number.isSafeInteger(num) && num > max) {
          max = num;
        }
      }
    }

    let next = max + 1;
    let candidate = `REF-DD-${String(next).padStart(6, '0')}`;
    while (existing.has(candidate)) {
      next++;
      candidate = `REF-DD-${String(next).padStart(6, '0')}`;
    }
    return candidate;
  }

  protected selectInvoice(row: PayableInvoice): void {
    this.selectedInvoiceId.set(row.invoice.id);
    this.manualForm.controls.amount.setValue(Number(row.invoice.amount));
  }

  protected close(): void {
    this.registering.set(false);
    this.editing.set(null);
    this.deleting.set(null);
  }

  protected confirmPayment(): void {
    const row = this.selected();
    if (!row || this.manualForm.invalid || this.saving()) {
      this.manualForm.markAllAsTouched();
      return;
    }
    const raw = this.manualForm.getRawValue();
    this.saving.set(true);

    this.api
      .registerPayment({
        invoiceId: row.invoice.id,
        amount: raw.amount,
        method: raw.method,
        externalReference: raw.externalReference,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.registering.set(false);
          this.toast.success(
            `Pago de ${row.client.fullName} registrado. La factura ${row.invoice.period} quedo pagada.`,
          );
          this.payments.reload();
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
      .updatePayment(current.id, {
        method: raw.method,
        amount: Number(raw.amount),
        status: raw.status,
        externalReference: raw.externalReference.trim(),
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.editing.set(null);
          this.toast.success('Pago actualizado y factura sincronizada.');
          this.payments.reload();
          this.invoices.reload();
        },
        error: (err: unknown) => {
          this.saving.set(false);
          this.toast.error(describeHttpError(err));
        },
      });
  }

  protected removePayment(): void {
    const current = this.deleting();
    if (!current || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.api.deletePayment(current.id).subscribe({
      next: () => {
        this.saving.set(false);
        this.deleting.set(null);
        this.toast.success('Pago eliminado y estado de factura actualizado.');
        this.payments.reload();
        this.invoices.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
  }

  protected reloadAll(): void {
    this.payments.reload();
    this.invoices.reload();
    this.clients.reload();
  }

  protected readonly cop = cop;
  protected readonly copCompact = copCompact;
  protected readonly percent = percent;
  protected readonly periodLabel = periodLabel;
  protected readonly initials = initials;
  protected readonly methodLabel = paymentMethodLabel;
  protected readonly statusLabel = paymentStatusLabel;
  protected readonly invoiceLabel = invoiceStatusLabel;
}
